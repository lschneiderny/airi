# hand-life - Work Plan

Status: H0 to H4 built on 2026-12-01 at the owner's request to build the whole change; H5 not started. Section 7 records what was built and measured. Builds on the [arm and hand plan](arm-hand-motion.md), whose calibrated hand, shape table and closing order this plan keeps. Roadmap row: Hands, in [`docs/ai/context/3d-character-roadmap.md`](../../docs/ai/context/3d-character-roadmap.md). Required reading for every worker: the `enforce-rules-for-render-loops`, `enforce-rules-for-typescript`, `enforce-rules-for-vitest` and `motion-qa` skills, [Body ownership](../../docs/ai/context/body-ownership.md), [Autonomous behavior](../../docs/ai/context/autonomous-behavior.md), and the nested `AGENTS.md` of each package touched.

## TL;DR (For humans)

**Goal.** Hands that look alive. Today the hands are the motion's most noticeable break in immersion: at rest they hold one shape for minutes, and the only movement on it is a slow wobble.

**What the data says.** ZeroEGGS records finger motion while one actor talks in 19 styles. In its calm "Still" style the fingers are not wobbling. They hold still (median speed under 1 degree per second) and move in a few discrete re-settles, 2 to 6 a minute. In its talking styles the fingers move 50 to 90 times a minute, at 100 to 190 degrees per second at the 95th percentile. Today's rest hand does neither: it drifts continuously and never makes a move.

**What this plan builds.** First a way to read fingers, because no lab reading looks at them today. Then constants fitted from ZeroEGGS. Then a rest hand that holds still and re-settles between several shapes. Then small finger fidgets and hands that respond to her mood. Then fingers that follow speech gestures. In parallel, a learned finger model in the lab that is wired in only if it reads closer to people than the hand-written version.

## 1. Evidence

### 1.1 The hand on `main`

- The rest hand is one shape, `HAND_SHAPES.relaxed` (`performance/hand-shapes.ts`). `BodyArms.drawRest` (`performance/arms.ts`) scales its curls by plus or minus 12 % every 40 to 120 s and eases to the new value with a 3 s time constant. That is a slow drift, not a move.
- On top of it every finger joint drifts: 60 % of a curl noise of about 3 degrees that the whole hand shares, and 40 % independent per joint. The spread drifts by 1 degree on its own stream. All of it is gated by `posture.amplitude`. The noise is never still, and it does not couple neighbouring fingers. Real fingers move with their neighbours (the ring and little fingers together, the index most on its own).
- A weight shift re-settles the hanging arm. Its finger share changes the curl a little.
- Gestures, emotions and acts switch between nine fixed shapes in the closing order (`handOrder`). The lip tap and thigh drum of S2b wave finger curls, but only inside those scripted acts.
- The roadmap's speech row records an open defect: a beat's hold curls the fingers down for 0.1 to 0.25 s before the half-open ready hand.
- No lab reading looks at fingers beyond `fingers.frozen` and `coverage.fingers`, whose gate policy notes "no finger reference dataset". The [motion against human data ADR](../../docs/ai/adr/2026-11-30-motion-against-human-data.md) lists fingers as not read.
- Motion traces already record finger bones (`MotionTrace.hasFingers`).

Today's rest hand has not been measured with the reading of section 2.1. Slice H0 measures it.

### 1.2 Human finger data in the reference store

Checked on 2026-12-01 by reading one take of each set:

| Set | Finger joints | Finger motion |
| --- | --- | --- |
| ZeroEGGS (`clean` BVH) | 40 | Yes. Glove-like: each finger moves at the knuckle (flexion and abduction), and its second and third joints carry one value together. The thumb moves at all three joints. |
| Geno retarget of ZeroEGGS | 40 | Yes, carried through the retarget. |
| Geno retargets of 100STYLE, LAFAN1 | 40 | No. Constant. |
| 100STYLE, LAFAN1, Bandai Namco | 0 | None. |
| AMASS (CMU, KIT, BMLrub, BMLmovi, HDM05, Eyes Japan) | MANO, 30 | No. Every hand pose is constant; these subsets have no hand capture. |

ZeroEGGS is the only source. It is one actor, standing and talking. Nothing in the store records hands while a person stands without speaking.

First readings, mean knuckle flexion of the four fingers, one take each. A move starts when the speed smoothed over 0.1 s rises above 10 degrees per second:

| Take | Moves per minute (left, right) | Share of time moving | Speed p50 / p95, deg/s |
| --- | --- | --- | --- |
| Still 1 | 4.6, 2.3 | 0 to 1 % | 0.6 to 0.7 / 3.2 to 4.4 |
| Still 2 | 6.2, 1.7 | 1 % | 0.6 to 0.8 / 3.2 to 4.4 |
| Pensive 1 | 60, 52 | 38 to 41 % | 5 / 95 to 108 |
| Relaxed 1 | 88, 59 | 37 to 55 % | 5 to 10 / 101 to 119 |
| Neutral 4 | 51, 48 | 73 to 76 % | 22 to 24 / 171 to 191 |

The detector is crude, and H0 replaces it. The direction is still clear: a calm hand is still between a few discrete moves, and a talking hand is busy.

## 2. Design

### 2.1 Hand reading (lab-tools)

A `hands` reading of any trace with finger bones and of any BVH with finger joints. It is axis-free, so a rig and a human take read alike. Per hand it reads:

- the knuckle curl of each finger, as the angle between the hand's direction and the proximal phalanx;
- the distal curl, the cascade across the fingers, the spread, and the thumb's flexion and opposition;
- moves per minute, the share of time still, hold lengths, speed p50 and p95, and the size of each move;
- how strongly neighbouring fingers' velocities correlate, compared with fingers farther apart;
- how finger moves line up in time with wrist moves.

ZeroEGGS takes give a reference band for each style. The reading is report only, like `realism`. The ADR's "fingers are not read" line changes in the same commit.

### 2.2 Fitted hand constants (lab)

A lab command fits these from ZeroEGGS, per style where the takes allow it:

- **Rest shapes:** clusters of the finger pose in windows where the wrist is slow, 4 to 6 of them, each with its weight.
- **Synergies:** a 2 to 3 component basis of finger curls and spread.
- **Move timing:** the interval between moves, and each move's duration and size, while the hand is still.
- **Talk relation:** finger state against the arm's gesture phase (rise, stroke, hold, sink).

The output is a small table of constants in `motion-driver-humanoid`. It cites the dataset and the command that regenerates it (decision D1).

### 2.3 Rest hand (motion-driver-humanoid)

These replace the single scaled shape and the continuous shared drift:

- **A repertoire.** The rest hand draws among the fitted rest shapes. A shape from the existing table stays the fallback until H1 lands.
- **Stillness between moves.** The noise drops to a sub-degree tremor. That still keeps `fingers.frozen` at 0.
- **Discrete re-settles.** Moves come at the fitted rate, each a minimum-jerk blend in the existing closing order toward a newly drawn shape. Some moves are partial: one or two fingers along a synergy, so neighbours move together.
- **Per side.** The two hands draw independently. A weight shift still triggers a re-settle.

### 2.4 Fidgets (motion-driver-humanoid)

Small figures on a hanging hand that take no reach and no gaze:

- the thumb rolling across the fingertips;
- a curl and release;
- a ripple of curl from the little finger to the index;
- a single tap of one finger.

They are phase tables like `ACT_SCRIPTS`, written by hand, because ZeroEGGS holds no idle fidgets. Any layer that takes the arm wins at once, as it wins over the noise today. Where they are scheduled is decision D2.

### 2.5 State (motion-driver-humanoid)

The factors the walk style already reads (`walkStyleFrom`) set which rest shapes the hand draws, how often it moves, and how often it fidgets. Each mood maps to a mix of ZeroEGGS styles:

- tense or scared: tighter shapes and more moves;
- tired or sad: looser shapes and fewer moves;
- calm: the Still and Relaxed fits.

The neutral factors give today's neutral rest pose as the repertoire's centre.

### 2.6 Talking hands (motion-driver-humanoid)

The fingers follow the gesture layer's phases by the fitted talk relation. This slice fixes the beat's curl dip of section 1.1. Mood sets how active the fingers are, by the same style mix as section 2.5.

### 2.7 Learned finger model (lab)

A small model in the lab that predicts the finger synergies from the wrist's motion and the speech envelope. It reuses the `gesture-model` trainer and runtime. Fingers given the arm are a much narrower problem than whole-body gesture, so this model may beat a recipe sooner than the body generator has. It is wired into the performer only if it reads closer to ZeroEGGS than H4 on the `hands` reading and its runtime cost is measured.

## 3. Slices

1. **H0, hand reading (M).** Section 2.1, with ZeroEGGS reference bands and a baseline of `main` on `idle-drive` and `speak` across the rig matrix. Acceptance: unit tests on synthetic hands (a held hand reads still, a coupled move reads correlated); the baseline is recorded in this plan.
2. **H1, fit (M).** Section 2.2. Acceptance: the regeneration command reproduces the table byte for byte; each cluster is shown as close-up stills on the reference rig.
3. **H2, rest hand (M).** Section 2.3. Changes default output. Acceptance: the `hands` reading of `idle-drive` falls inside the Still band for moves per minute, share of time still and neighbour correlation; deterministic checks of section 4 pass.
4. **H3, fidgets and state (M).** Sections 2.4 and 2.5. Acceptance: unit tests for monotonic response to tension and fatigue; each fidget plays when cued on the rig matrix; deterministic checks pass.
5. **H4, talking hands (M).** Section 2.6. Acceptance: the `hands` reading of `speak` moves toward the Neutral and Relaxed bands from its H0 baseline; the beat's curl dip is gone; `gesture-timing` keeps its results.
6. **H5, learned finger model (M to L).** Section 2.7, in the lab. It runs beside H2 to H4 once H1 lands, and it is compared with H4 on the `hands` reading.

H0 and H1 touch only lab-tools. H2 needs H1. H3 needs H2. H4 needs H1.

## 4. How it is judged

1. **Deterministic, gating:** no finger channel beyond its limit (`limitChannel`); the act layer's per-tick smoothness bound on every finger channel; `fingers.frozen` stays 0; `qa:motion3d diff` stays IDENTICAL on scenarios a slice does not mean to change.
2. **Reading, report only:** the `hands` reading against the ZeroEGGS bands, as each slice's acceptance states.
3. **Visual review:** close-up stills and clips (the T0 close-up of `lab:motion3d frames` and `clip`) on the rig matrix, by a reviewer who did not write the change. The owner reviews them later from the motion review backlog; that review does not block landing.

Rig matrix: the one of the arm and hand plan.

## 5. Decisions (defaults applied; the owner can veto)

- **D1. Commit fitted constants, not data.** ZeroEGGS is CC BY-NC-ND. The project is non-commercial, and the owner ruled on 2026-12-01 that its licence is no obstacle, fitted constants included. The repository gets the fitted numbers with a citation, like the ANSUR II sizes. Clips and frames stay out of git, as the reference store requires. Trained weights stay out too, as the human data ADR already does for its generator.
- **D2. Fidgets are texture in the arm layer, not idle kinds.** They last under a second, claim neither the arm nor the gaze, and give way to every layer, so they sit with the arm's noise and re-settles, not with the mind's idle policy. `autonomous-behavior.md` gains a row that names them and says why the mind does not see them.
- **D3. Synergies fit and drive the rest hand's moves only.** The nine-shape table stays the authoring surface for gestures, emotions and acts. A full rewrite of the hand to a few synergy controls waits until H2 to H4 show where the table runs out.
- **D4. Default on.** Like idle variety, the new rest hand plays on every card once its slice lands. It is not opt-in.
- **D5. MMD performer only.** Live2D has no fingers. VRM stays out of scope, as in the arm and hand plan.

## 6. Open

- No data records the hands of a person standing without speaking. The Still fit stands in for idle. AMASS's TCD hand subset and BEAT2 may fill the gap; neither is fetched, and their content and licences are unverified.
- ZeroEGGS's glove gives each finger's second and third joints one value, so the fit cannot separate them. The shape table's cascade stays hand-written.
- Fingers do not yet conform to contact (a hand resting on a thigh or a skirt).

## 7. Outcome (2026-12-01)

### What was built

- **H0, reading.** `pnpm lab:motion3d fingers <run>...`, not `hands`, which already names the hand sheet command. It reads the four fingers' knuckle and middle joints and the spread from a palm frame; it does not read the thumb or the distal joints, because the glove records neither apart. It refuses rendered traces off their frame grid, as `realism` does. The human data ADR keeps its "fingers are not read" line: ADR bodies are history. The roadmap's Hands row and the lab-tools README carry the change.
- **H1, fit.** `pnpm lab:motion3d fingers fit` writes `packages/lab-tools/fixtures/motion3d/fingers-v1.json` from the 67 non-mirrored takes in 2 minutes. Five rest clusters; the hyperextended one (6.5 % of rest frames) is left out of the performer. Three synergies explain 88, 7 and 3 % of the variance. The talk relation of section 2.2 was not fitted.
- **H2, rest hand.** Four rest kinds (`open`, `relaxed`, `curled`, `closed`), applied as each cluster's difference from the relaxed cluster on top of the performer's reviewed relaxed shape, so the rig's own hand stays the centre. Idle moves at 2 a minute (the Still band's P90 is 2.3), 35 % of them to another kind. A weight shift no longer re-settles the hand: that made runs path-dependent and broke the layer tests. The old shared curl drift is gone; a tremor along the first two synergies and each joint remains.
- **H3, fidgets and state.** Four fidgets (thumb rub, curl and release, ripple, tap) as arm-layer texture (D2), none while she speaks, walks, dozes or sleeps. Mood mixes the ZeroEGGS styles (`handStyleMix`) for rest shares and timing, by hand-chosen weights.
- **H4, talking hands, partly.** While she speaks the hand moves along the synergies at the mixed style's timing and 0.7 of its size, and goes home within a second of the end of speech. It does not follow the gesture phases by a fitted relation. Layers that pose the hand replace this articulation: an override by its activation, an additive layer (emotion shapes, self-touch keys, the arm swing's flick) by counting from the living hand (`PerformanceContext.hand`). The beat's curl dip of section 1.1 was not addressed.
- **H5** was not started.

### Measured

`idle-drive` (240 s) and `speak`, seed 1, on Chisa, Chisa in her swimsuit, Ellen and Aemeath, before (`main` at 9097a871b) and after, read with `lab:motion3d fingers` against the Still and Neutral bands. All four rigs read almost alike. Both hands of the four rigs are counted together:

| Feature | Idle before | Idle after | Still band | Speak before | Speak after | Neutral band |
| --- | --- | --- | --- | --- | --- | --- |
| Moves per minute | 0 to 0.5 | 1.5 to 2.25 | 0.55 to 2.28 | 8 to 21 | 16 to 22 | 15.1 to 24.3 |
| Share of time still | 0.83 to 0.86 | 0.96 to 0.98 | 0.97 to 0.99 | 0.57 to 0.78 | 0.69 to 0.76 | 0.14 to 0.32 |
| Speed p50, deg/s | 1.5 to 1.6 | 0.43 to 0.44 | 0.34 to 0.41 | 1.6 to 2.5 | 0.6 to 0.8 | 9.5 to 22.7 |
| Speed p95, deg/s | 4.1 to 4.5 | 1.5 to 2.1 | 1.05 to 2.0 | 15.7 to 23 | 17.9 to 29.8 | 89.6 to 147.7 |
| Move size p50, deg | 15.2 to 15.5 | 8.9 to 9.3 | 0.7 to 3.7 | 3.8 to 4.4 | 3.3 to 4.8 | 3.0 to 12.7 |
| Neighbour correlation | 0.70 to 0.78 | 0.62 to 0.99 | 0.92 to 0.99 | 0.96 to 0.98 | 0.98 to 1.00 | 0.96 to 0.99 |

Values inside their band, of 56 per scenario (closure left out, because the rig's rest hand is more closed than the glove's): idle 8 before, 20 after; speak 20 before, 24 after.

- **Idle** meets H2's acceptance for moves per minute and comes within a few hundredths of the Still band for stillness and speed. Its moves are larger than the takes' (9 degrees against 1): a re-settle to another kind is a big move, and the Still takes rarely change kind. The hand that fidgeted reads a low neighbour correlation, since fidgets move fingers apart.
- **Speak** does not meet H4's acceptance. Moves per minute and the far-finger correlation moved into their bands, but the median speed fell further from the band: the gesture layer poses the hand for most of a speech, its shapes hold still, and the old drift that kept the hand moving is gone. Talking hands are the next gap: articulation under a held gesture shape, or the fitted talk relation, or H5.

Clips: `.temp/qa/hand-life/clips/` holds before and after close-ups of the right hand for `speak` (4 to 16 s) and `idle-drive` (20 to 50 s) on Chisa. The motion review backlog has the visual review.

### Decisions taken while building

- The rest kinds are differences on the reviewed relaxed shape, not the glove's absolute shapes, so each rig keeps the hand its calibration was reviewed with.
- The thumb follows the hand's closure by a fixed share; the glove gives no thumb to fit.
- The weight shift's re-settle of the hand was dropped (path dependence, see H2).
- Articulation is 0.7 of the human size, so the gesture shapes still read.

