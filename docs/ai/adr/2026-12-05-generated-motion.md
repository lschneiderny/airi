# Generated motion: the app plays no recorded take

Date: 2026-12-05
Status: accepted. On 2026-12-05 the owner rejected playback of recorded takes at runtime and confirmed the rules below, which [issue 174](https://github.com/lschneiderny/airi/issues/174) specifies. The owner has not reviewed the restored motion in the running app. Superseded in part on 2026-12-16 by the [curated motion library ADR](2026-12-16-curated-motion-library.md): its decisions 1 and 2 replace decisions 1 and 2 below for the curated library in `packages/motion-library`, so the app may ship approved motion. The rules for capture data stand, and the generated system stays as the comparison and the fallback. Current rules: [Body ownership](../context/body-ownership.md).

Supersedes the [captured motion base ADR](2026-12-04-captured-motion-base.md) and the [local captured library ADR](2026-12-05-local-captured-library.md).

## Context

The captured motion base played recorded human takes under the generated layers: standing takes cross-faded while she stands, and captured strides at the gait's stride phase while she walks. A local library added relaxed stands solved from ZeroEGGS, which a development build and a headless run could play.

The owner rejects both. The project generates motion, and a recorded take that plays at runtime is not generated, whichever layer plays it. The better of the two stands also came from capture data whose licence forbids sharing anything made from it, so no release could play it.

Before the captured base, hand-written generators were tuned for five weeks by agents that cannot see motion. The captured motion base ADR counts 521 commits, 164 of them fixes. The owner could not say what was wrong with the result, because one fault hid the rest: the owner's description of the generated walk is that the head bobs like a chicken. After watching the captured walk beside the generated walk in pull request 172, the owner concluded that the generated walk needs a few major faults fixed to match it.

The [motion against human data ADR](2026-11-30-motion-against-human-data.md) had rejected clip playback and motion matching from the datasets, and the captured motion base ADR reversed that for the base layer. This ADR restores the rejection.

## Decision

1. The app ships no recorded take and plays none, as a base layer or otherwise. Capture data is used offline: to fit a generator's constants, to train models, to diagnose a fault, and as the reference beside generated motion in review.
2. Rule 7 of [body ownership](../context/body-ownership.md) reads "the app ships no motion clips" again, and it now names capture data.
3. Clips that a user imports, and the clip actions made from them (milestone M3 of the [3D character roadmap](../context/3d-character-roadmap.md)), are unchanged. The rule is about what the app ships and what plays as her own motion.
4. A generator stores no samples of a take, produces motion of any length without repeating, and follows its inputs (speed, mood, speech, attention) continuously. A fitted function of the stride phase passes this test. A fitted stochastic process passes it. Stored strides fail it. A trained model counts as generation, as the motion against human data ADR ruled.
5. The stand's generators and the gait's writers of the arms, the trunk and the head return as they were at `42763200d`, the commit before the captured base, with their hand-tuned constants. Each constant stays as restored until its generator reaches the top of a worst-first list.
6. From then on, that generator's numbers come from an offline fit to human capture, read in the performer's channels. The fit writes a committed fixture that holds each fitted value and the spread it was fitted from, and a test holds the code equal to the fixture. The finger fit of the [hand life plan](../../../.omo/plans/hand-life.md) already works this way (`packages/lab-tools/fixtures/motion3d/fingers-v1.json`). An agent changes such a number only by changing the fit or the generator's form.
7. The body follows the performance state that Natural computes. It gets no second source of life.
8. The lab keeps the solver that reads capture into the performer's channels (`packages/lab-tools/src/t2-3d/captured/`), because the fits read capture through it. `lab:motion3d captured build` writes its library only to the file that `--out` names, and no runtime package holds or reads one.

The spec also says how the restored motion is judged and tuned. The owner watches the whole motion, marks the worst thing about it, and an agent fixes the top of that list. The glossary defines [worst first](../context/glossary.md#worst-first) and the [reference recording](../context/glossary.md#reference-recording) that the owner compares against.

## What was removed

- `BodyCapturedBase` and the performer's `captured` option.
- The committed library `100style.json`, twelve standing takes and eight walk strides solved from 100STYLE, and the `./captured` export of `@proj-airi/motion-driver-humanoid`. The channel list and the file format moved to lab-tools.
- The loader that passed `library.local.json` to the MMD scene in a development build.
- The run recipe's `captured` knob (`qa:motion3d run --captured local`).

Work that landed after the captured base stays: the pose recording of the headless runner, the `head-at-step-rate` line of `walk-form` with its fixture, and `lab:motion3d clip --pose trace`.

## The captured side after this change

No checkout after this change can run the captured stand or walk. Their only record is the reference recordings in the QA store, made at `463daef0a` on six rigs: the walk and the stand with the built-in library, each as a scored trace and a pose recording, and the stand with a local library. `lab:motion3d clip --compare --pose trace` poses a reference from its stored trace, so a side-by-side clip needs no playback code. `frames`, and `clip` without `--pose trace`, re-run a trace's recipe for the skinned bones that the trace lacks, and refuse a re-run that does not reproduce the trace. `frames` refuses Chisa's reference walk that way.

A recording made with the local library never leaves the local network. It is never attached to a pull request or an issue.

## Correction

The local captured library ADR calls the ZeroEGGS actor male: "All stands come from one male actor." The [ZeroEGGS README](https://github.com/ubisoft/ubisoft-laforge-ZeroEGGS) says that the dataset "contains 67 sequences of monologues performed by a female actor". That ADR's body is not edited.

## Licences

Research for this decision is in [Shareable motion sources](../audits/2026-12-05-shareable-motion-sources.md): the licences of capture data and of motion models, and what a no-derivatives clause covers. The note was written to find motion that a committed library could play. Under this ADR nothing built from it ships as motion; its findings say which data a fit or a training run may read and what a fit may commit.

Facts fitted from no-derivatives data may be committed where no other source exists. The owner ruled so for the finger fit on 2026-12-01 (decision D1 of the hand life plan), which commits constants fitted from ZeroEGGS and no clip or frame. The note's question 3 gives the ground: Creative Commons states that a licence does not reach facts taken from the data. A mean, a variance or a rate is a fact. A curve that reproduces a take is not, and decision 4 already excludes it.

## Measurements

`qa:motion3d diff` compares a run at this change with the same run at `42763200d`, on Chisa at seed 1 with each scenario's default length. It prints `IDENTICAL` for every block of the `idle`, `speak` and `walk` scenarios: header, rig, detail, rot, root, channels and events.

A production build of the desktop app holds no part of the removed library. None of these strings occurs in its output, and each occurs in the MMD scene's chunk of a build at `463daef0a`: the take names `big-steps-idle`, `duck-foot-idle`, `pigeon-toed-idle` and `together-step-idle`, the channel name `pelvisSide`, `ianxmason` from the library's source address, and `BodyCapturedBase`. The MMD scene's chunk is 1,020,749 bytes, against 1,342,745 at `463daef0a`. The dataset names 100STYLE and ZeroEGGS still occur in that chunk, in comments that cite what a constant was fitted from.

Both builds ran with the build check of the settings search switched off in the working tree. At `463daef0a` the build already fails at that check, on five setting names in files that this change does not touch.

## Consequences

- Her stand and her walk's arms, trunk and head are those of `42763200d` again, with their faults. `walk-form` reads the head's pitch at the step rate as 5.49 degrees on Chisa where the capture walks read 0.38 to 0.95. [Issue 181](https://github.com/lschneiderny/airi/issues/181) refits the gait's per-step pitch of the trunk and the head.
- The readings that the captured motion base ADR reported for the captured side no longer describe the app. Before the captured base, `lab:motion3d realism` read the idle's manner at 3.69 times a held-out person's distance from people and the walk's at 3.76. The restored motion is that motion.
- A release build carries no capture data and so no licence question. The MMD scene's lazy chunk is 322 kB smaller.
- The follow-ups of the two superseded ADRs that add playback are dropped: captured start, stop and turn transitions, mood walks played from other 100STYLE styles, a captured base for talking, and a run-time import of a local library.
- Evidence for a fix to generated motion is a side-by-side clip with the reference recording, until the motion review site shows pose recordings.

## Not met

- The restored constants are hand-tuned. None has been refitted yet.
- Talk has no reference recording. It is judged without one until a later decision.
- `clip --pose trace` poses the bones that a trace holds. On Chisa, 46 skinned bones (twist, hair and accessory bones) stay at bind on the reference side.
