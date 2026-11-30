# Motion against human data: read runs as people move, and learn gestures from them

Date: 2026-11-30
Status: accepted. The owner asked on 2026-11-30 why agents struggle to make good MMD motion, chose the five steps below, and delegated the design. Feel is reviewed later from the backlog, as before.

## Context

From 2026-10-30 to 2026-11-30, 428 commits changed `motion-driver-humanoid` or `stage-ui-mmd`. 152 of them are fixes, many to motion that an earlier commit had just tuned. Most MMD motion is hand-written recipes with typed constants: phrase timings, spring stiffnesses, sway amplitudes. Hand-written metrics check them, and correctors repair them after the fact. An agent cannot see or feel a motion, so a recipe changes until its own metrics pass, and the next complaint starts another round.

Human motion data arrived late. The reference ingest came on 2026-11-11, after most recipes were written, and its clips were compared one metric at a time against bands. Nothing read a character run and a human clip in the same terms, and nothing learned motion from the clips.

The owner set three limits. The owner must not block motion work; the furthest the owner goes is a backlog to review. The project is not commercial, so non-commercial datasets and models are allowed. A trained model counts as generation, not as clip playback.

## Decision

1. **Body channels any rig shares.** `lab-tools` reads any motion trace as 16 body channels: pelvis height, trunk and head turns, and each arm's flex, abduction, twist and elbow in the performer's own arm convention. Character runs and human clips read alike, so one number means one thing for both. The [Geno retargets](https://github.com/orangeduck/geno) bring LAFAN1, ZeroEGGS, Motorica and 100STYLE onto one skeleton, read with a new `geno` skeleton profile. The BVH parser accepts a joint translation within 2 % of the joint's offset as a rigid bone, because 100STYLE's knees stretch by about 1 %. It still refuses a larger stretch.
2. **A realism reading, report only.** `lab:motion3d realism` fits a Gaussian per class (`talk`, `idle`, `walk`) and per feature group (`amount`, `manner`) over 23 window features of human clips. It reads a run as the Fréchet distance to that fit, ranked against the distances of whole held-out human takes. It names the features that push a run's farthest windows out. Hand features come from hand positions, because the arm angles wrap and lock where abduction reaches 90°. It never passes or fails a run, and no constant is tuned to move its numbers. A trained classifier critic was rejected. Its score cannot explain itself, and a generator trained against it learns to fool it. A density over named features says where a motion differs and stays fixed while recipes change.
3. **A learned gesture generator in the lab.** `lab:motion3d gesture-model` exports the ZeroEGGS talk clips as trunk and head turns and arm segment directions, with voice inputs the app has at runtime: the lip-sync mouth level and Natural's speech-onset envelopes. A `uv` script trains a small autoregressive GRU on the CPU. A TypeScript runtime replays the trainer's check rollout before it generates anything. The generator stays in the lab: it is not wired into the performer until it reads closer to human talk than the performer and its runtime cost is measured. Weights are not committed; they are retrained from the script or kept in the NAS QA store.
4. **A review backlog the owner can watch.** `lab:motion3d vmd` exports a run as a VMD for the run's PMX, so the owner can play it in Blender with mmd_tools or in MikuMikuDance without starting the app. The `/vault-sync` motion backlog note lists base-versus-tip clips from `lab:motion3d clip --compare`, the VMDs, and the realism readings of the changed scenarios.
5. **Three attempts, then diagnose.** After three failed attempts at one motion, an agent stops changing constants, reads the run with `realism` and against the reference clips, and files the finding to the backlog. The rule is in the motion-qa skill.

## Measurements

The fit uses 134 ZeroEGGS talk clips; 26 whole takes, every fifth with its mirror, are held out. Idle and walk use 14 everyday 100STYLE styles; 3 are held out. A run is "farther than X %" when its distance exceeds that share of held-out human takes. "Ratio" is its distance over the median held-out take.

| Reading | `amount` | `manner` |
| --- | --- | --- |
| Held-out human take, `005_Neutral_4` (whole take) | farther than 38 % | farther than 12 % |
| Held-out human take, `010_Sad_4` (whole take) | farther than 58 % | farther than 23 % |
| Chisa `speak` against talk (90 s, seed 1) | farther than 100 %, ratio 3.5 | farther than 85 %, ratio 1.8 |
| Chisa `idle` against idle (90 s, seed 1) | farther than 33 %, ratio 1.0 | farther than 100 %, ratio 3.7, 35 % of windows outlying |

On `speak`, the hands sit lower and closer to the body than people's (hand height z −1.3, forward z −1.9), and the elbows are straighter (z −1.8). The farthest `manner` windows are driven by `arm.elbowHand` at −4.1 to −4.5 SD: the hand moves without the elbow. On `idle`, what differs is the manner of her stillness, not its size.

The held-out talk takes are not all alike. Their `manner` distances run from 1.7 to 73, and one take with its mirror sits beyond 68. That is why a run is ranked against the takes rather than given a pass mark.

### The first gesture generator

The GRU trained for 4000 steps (24 minutes on the CPU) to a held-out negative log-likelihood of −0.72 per normalised channel. It was driven with the voice level of the same `speak` run and read against human talk:

| Generator on the `speak` voice | `amount` ratio | `manner` ratio | `manner` farther than |
| --- | --- | --- | --- |
| Performer, for comparison | 3.5 | 1.8 | 85 % |
| Temperature 1, seeds 1 to 3 | 2.4 to 2049 | 19.5 to 22.5 | 100 % |
| Temperature 0.7, seeds 1 to 3 | 22 to 335 | 17.7 to 19.2 | 100 % |
| Temperature 0.3, seed 1 | 151 | 10.9 | 92 % |
| Temperature 0 (the mean), seed 1 | 162 | 7.0 | 92 % |

It reads farther from people than the performer at every setting, so it stays in the lab. The readings name two failures:

- **Frame noise.** Each frame's change is drawn independently at 60 Hz, so the noise enters the increments and accumulates. At temperature 1, seed 1, the hands, head and trunk move at 4.4 to 4.8 Hz, about 5 SD above people.
- **Drift.** The pose is the sum of the deltas, and nothing pulls it back. With seed 1 at temperature 1, by the end of 90 s the head has turned through −8 rad and the trunk leans 1.4 rad. At temperature 0 the mean also collapses toward stillness: hand speed is a fifth of the performer's.

A next attempt should predict the pose itself, or a few frames at a time, rather than one frame's change. It should also train on its own rollouts, so drift is penalised in training. The data, the realism reading, and the runtime check stay as they are.

## Consequences

- An agent changing MMD motion can say where a run differs from people, in named features, before and after the change. The motion-qa skill says to read `realism` before and after.
- The reference clips and the NAS reference directory become a dependency of `realism fit` and `gesture-model export`. Reading a run needs only the committed `fixtures/motion3d/realism-v1.json`.
- The owner can review a motion change from a clip pair or a VMD in the backlog without running the app.
- ZeroEGGS is one actor on a stage, larger than a desk companion, so `amount` reads style as much as realism. `manner` is the group to read first.

Not covered:

- Wrists, fingers, legs and gaze are not read. The pelvis is read only for height.
- Live2D runs have no body channels and are not read.
- The `talk` class has one speaker. Idle and walk come from one 100STYLE performer.
- The generator's voice input approximates the app's lip-sync level from the recordings' loudness; the TTS voice's level differs.
- No runtime wiring for the generator, and no visual review of its motion. The first generator does not beat the performer.

## Alternatives

- **A discriminator critic.** Rejected for the reasons in decision 2.
- **Clip playback or motion matching from the datasets.** Rejected: the project generates motion, and a trained model counts as generation.
- **Larger generators (diffusion, transformers).** Deferred: a small GRU runs per frame in JavaScript, and it must first beat the performer.
- **Tuning recipes to the realism numbers.** Rejected: the reading would become another metric to satisfy.
