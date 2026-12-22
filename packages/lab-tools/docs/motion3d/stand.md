# The stand against standing people

The body performer stands her on her legs by a fit to capture (`STAND_FIT` in `@proj-airi/motion-driver-humanoid/performance`). `src/t2-3d/stand/` holds the reading, the capture sources, the fit and its lines.

- **Reading.** `readStand` takes joint positions at 30 Hz in leg lengths, so a headless run and a capture take read alike.
  The hips are the two leg joints, never a skeleton's hips bone, which sits at the waist on a rig and between the leg joints on a capture skeleton.
  Only stretches of 12 s or more with both feet planted are read.
  The weight is the pelvis sideways over the feet in half ankle spacings, where 1 is over the ankle; it is parked beyond 0.3.
  A stay is the time beyond 0.3 on one side, and a leg is the time on one foot between two shifts.
  A return is a time inside 0.3 between two stays on the same side, and the home foot is the side with more of a take's parked time.
  The rules are those of the [StayStill stand measurements](../../../../docs/ai/audits/2026-12-05-staystill-stand-measurements.md), and the reader gives that note's numbers for the same takes.
- **Bands by rate.** Each series (pelvis, hip line, shoulder line, trunk lean, head, hands; position and rotation, each axis) is split into what is slower than 0.1 Hz, what is faster than 1 Hz and what lies between, and its size is the root mean square of a band in a 30 s window. A stretch shorter than a window gives only the fast band.
- **Links.** The capture solver (`src/t2-3d/captured/solve.ts`) reads each frame into the performer's channels, on a run and on a Geno retarget take alike.
  A link's answer to the weight is its mean with the weight on the left foot less its mean on the right, for each half ankle spacing between the two.
  The mid and upper trunk are read together as the chest: a skeleton with two trunk joints has that turn in one joint.
- **Sources.** `people` are the 50 StayStill idle takes on the capture's own skeleton (MIT), cut by the note's filter.
  `relaxed` are the five ZeroEGGS Relaxed takes and `atEase` the ZeroEGGS Still take (CC BY-NC-ND 4.0, Geno retarget).
  `speakers` are BEAT's 449 English speech takes of 30 speakers on BEAT's own skeleton (Apache-2.0), read where both feet stay planted for 12 s or more: they stand and talk, so they measure the weight and the pelvis between utterances and not the trunk, head or hands.
  `quiet` are the stands before the 14 everyday 100STYLE walks (CC BY 4.0, Geno retarget), cut to the dataset's own frame ranges.
  `STAND_SOURCES` says what each is trusted for.
  StayStill is trusted for the pelvis sideways and not for the hip line, the knees or the feet.
- **Fit.** The target is the relaxed stand that parks long on one leg.
  Fitted to `relaxed`, from no-derivatives data because no permissive source holds them: how long a leg lasts on the home foot and on the other (a log-normal each; each median is the most likely one with cut legs counted as at least their length, and both most likely deviations take one factor that makes the mean of a home leg and an off leg the actor's planted time for each shift), how long a shift takes between the two parked points, each trunk link's answer, how far from the middle of the feet the pelvis parks in leg lengths, and how far the hips roll while she parks (each take's 95th percentile; the hips' roll bound leaves their P95 free).
  `people` and `speakers` show the home foot too: the share of parked time on it is 0.68 at the median of the people's two-minute takes and 0.81 of the speakers' one-minute takes.
  Fitted to `people`: how far the pelvis parks in half ankle spacings, from stays as long as the relaxed median leg, and how one person's stays differ from each other.
  Fitted to `atEase`: the lower trunk's slow fore-aft pitch.
  Fitted to `speakers`: the pelvis's slow fore-aft drift, which the people read alike (median 0.0145 against 0.0155 leg lengths).
- **Fixture.** `fixtures/motion3d/stand-v2.json` holds each source's dataset and licence, every reading's P5, P50 and P95 over each source's takes, how each source's weight stays and shifts, and each fitted value with its spread.
  Only derived statistics are committed.
  Write it with `pnpm lab:motion3d stand fit --from <reference directory> --out <new fit.json>`. The tests in `src/t2-3d/stand/fit.test.ts` hold the performer's constants equal to the fixture, and hold the fixture equal to a rebuild when `AIRI_QA_MOCAP_DIR` names the reference directory.
- **Reading a run.** `pnpm lab:motion3d stand <standing run>...` prints each line as `PASS` or `FAIL` with the run's reading and the capture's P5 to P95, and exits 1 when a line fails.
  `--table` adds every reading beside every source.
  A line is a reading that a run and a take give alike; the median stay and the median leg are not lines, because a take of two minutes cuts the long legs that a run of ten minutes holds.

Limits:

- The sources disagree on how often the weight comes back toward the middle within a leg: the actor 0.5 times a minute parked (four returns in all), the speakers 3.1 and the people 4.3 at their medians. The stand has no returns, and no fit says how many.
- The relaxed stand is one actor in five takes, so her bands are narrow. She talks, so her head and hands are no measure of a silent stand.
- The run's free hip drop and shoulder line are read from joints and the trunk's answers from the solver's channels. The two readings of one body differ between skeletons, so a fit to the channels does not put the joint lines inside capture.
- A 60 s run has about five stays, and its readings spread more than a take's.
- A run's joint positions are rebuilt through the trace's canonical parents, which hang the spine from the hips. On a rig whose spine hangs from the root, the hips' roll swings the rebuilt spine by the rest offset between the two bones: 0.0001 leg lengths on Chisa and 0.0012 on Ellen at a roll of 9 degrees.
- A run is read only from a trace that has a chest and both clavicles, which the solver needs.
