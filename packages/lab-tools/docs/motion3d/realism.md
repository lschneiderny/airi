# Realism against human motion

```bash
pnpm lab:motion3d realism [--model <realism model.json>] [--class talk|idle|walk] <run dir>...
pnpm lab:motion3d realism fit --from <reference directory> --out <new realism model.json> [--manifest <clips.json>]
```

The gate's bands judge one metric at a time against bounds. `realism` instead reads how far a run's whole motion sits from human motion of its class, and which features put it there. It never passes or fails anything, and nothing is tuned to move its numbers; agents use it to find where a motion differs from people before they change a recipe.

- **Body channels.** `src/t2-3d/realism/body-pose.ts` reads any trace, a character run on any rig or a human clip on any capture skeleton, as the same 16 channels: the pelvis height, the trunk's turn against the pelvis's facing, the head's turn against the chest, and each arm's flex, abduction, twist and elbow in the performer's own convention, so `armSegmentsFromAngles` turns them back into the performer's segment directions.
  The arms come from the trace's forward kinematics in the upper chest's frame, and rotations are measured from the source's own rest, so T-pose, A-pose and the Geno retargets' stacked zero pose read alike.
  Hand features are taken from hand positions, because flex and twist wrap and lock where abduction reaches 90°. The wrists and fingers are not read.
- **Features.** Every 4 s window, 2 s apart, gives 23 features in two groups.
  `amount` is how much and where: hand placement, gesture space, hand speed, elbow bend, trunk and head lean and sway.
  `amount` differs between people's styles as much as between people and the character.
  `manner` is how, free of size: the shape of the hand speed profile, how often hands and head hold still, the effective frequencies of the hands, head and trunk, and how the elbow, both hands, trunk and head move together.
  `src/t2-3d/realism/features.ts` documents each one.
- **The human model.** `realism fit` reads the clips of `fixtures/motion3d/realism-clips.json` from the reference directory (the NAS `dtuber-external/motion` folder): talk from the ZeroEGGS monologues, idle and walk from 14 everyday 100STYLE styles, all through the Geno retargets (`geno` skeleton profile).
  It reads each 100STYLE take inside the dataset's `Frame_Cuts.csv` range for its kind, as the gate reads its `100style` clips: a Geno retarget keeps the source's frames, and outside that range the actor holds a T-pose or walks on and off (version 2; version 1 read each take whole).
  The walk fits read the same manifest's takes whole and pick their walking spans by speed; the stand fit cuts its own.
  The model file records the rule and each take's kept share: 28 to 53 % of a stand, 78 to 93 % of a walk.
  For each class and group it stores the fitting windows' means, deviations and covariance, the P50 and P95 of the held-out windows' distances, and, when at least two held-out takes reach 8 windows (about 18 s), the Fréchet distance of each such take, in `fixtures/motion3d/realism-v2.json`. Only derived statistics are committed.
  Held-out clips are takes the fit never saw (every fifth ZeroEGGS take with its mirror, and three 100STYLE styles).
  The 100STYLE stands last 7 to 24 s once cut, so no idle take held out reaches 8 windows: it reads a run's distance and its windows past the human P95, and prints `-` for the take comparison.
- **The reading.** For each run, and for the runs pooled when several are given, it prints and writes `realism.json` and `realism.txt`: each group's Fréchet distance between the run's windows and the human fit, the share of held-out human takes the run is farther out than, the ratio to the median human take, and the share of the run's windows farther than 95 % of held-out human windows; each feature's run mean, its z against the human fit, and the share of windows outside the human P5 to P95; and each group's five farthest windows with the features that push them out.
  The class comes from the run's scenario class (`talk`, `idle`, `walk`); pass `--class` for others.

Read `manner` first: a run farther than most held-out human takes in `manner` moves in a way people do not, whatever its style.
Read `amount` as a style difference unless the character is meant to move like the reference performers;
ZeroEGGS is one actor on a stage, larger than a desk companion.
Each held-out take is about 2 minutes, so compare runs of 60 s or more.
The ZeroEGGS and LAFAN1 data are CC BY-NC-ND and the Geno retargets non-commercial; this fork is not commercial.
