# Local captured library: relaxed stands from capture data that may not be shared

Date: 2026-12-05
Status: accepted. On 2026-12-05 the owner set the goal for MMD motion as a deeper version of what the Live2D character does, said that the project is not commercial, and approved a local, uncommitted library for the stand. The owner has not reviewed the result by eye. Superseded on 2026-12-05 by [Generated motion](2026-12-05-generated-motion.md).

## Context

The [captured motion base](2026-12-04-captured-motion-base.md) left the stand close to symmetric, because the actor of its capture stands upright in every standing take. A search of the capture data at hand on 2026-12-05 found one source of a relaxed stand:

- **100STYLE.** None of the 100 styles' standing takes shifts weight in a relaxed way. The pelvis stays within about 0.3 half ankle spacings of the middle and the hips within about 1 degree of level, except in styles that act a limp or a lean.
- **CMU.** Twenty standing and waiting clips are short (6 to 52 s), noisy, and either centred or stepping about.
- **ZeroEGGS**, as retargeted to the Geno skeleton. In its five `Relaxed` takes, about eleven minutes, the actor parks his weight over one foot for 10 to 30 s at a time, with the pelvis 0.6 to 0.7 half ankle spacings toward that foot and the free hip 5 to 6 degrees lower, and shifts 8 to 18 times a take. His feet stay planted 86 % to 95 % of the time.

ZeroEGGS is licensed CC BY-NC-ND 4.0. The project is not commercial, so the non-commercial clause is no obstacle. The no-derivatives clause forbids sharing anything made from the data. This repository is public and its desktop releases are published, so a library solved from ZeroEGGS can be neither committed nor bundled. Rule 7 of [body ownership](../context/body-ownership.md) already says that the app ships no capture data whose licence forbids redistribution.

## Decision

1. **A checkout can hold a local library.** `packages/motion-driver-humanoid/src/captured/library.local.json` is a whole `CapturedLibraryFile`, built on the machine that plays it. Git ignores it (`*.local.*`). Its `idleSource` field credits the capture its stands come from.
2. **Only a development build of the app plays it.** The MMD scene passes the local library to `MMDBody` when the file exists and logs that it does. The file is read through a glob that only a development build evaluates, so a production build, which is what a release publishes, never holds it. Tests play the built-in library on every machine. Deleting the file returns the app to the built-in library.
3. **A headless run plays it on request.** `qa:motion3d run --captured local` is a run recipe knob, recorded in the trace source, so `frames` and `clip` re-run it. The default stays the built-in library, so a test or a gate reads the same motion on every machine. A run that reads the built-in library on a checkout that holds a local one prints that the app's development build plays the other.
4. **The build keeps how the actor stands and drops how he talks.** `lab:motion3d captured build --zeroeggs` cuts the relaxed takes into the stretches of at least 12 s through which both feet stay planted. The actor speaks and gestures through them. Played as they are, the neck and head moved 21.6 degrees a second on average, against 2.6 in the silent 100STYLE stands, and she nodded and looked down as if talking without sound. The build therefore:
   - low-passes the pelvis and the trunk with a Gaussian of 0.35 s, which keeps the stand and the weight shifts, which take a second or more, and removes the beats of speech;
   - takes the head from the 100STYLE stands as its turn from the facing, so the head stays level and faces ahead while the chest leans and turns under it;
   - takes the arms from the same stands, each shoulder keeping its angle to the vertical, so the arms hang while the chest leans;
   - plays those stands one after another above the chest, cross-faded over 1.5 s as the player cross-fades its idle spans. Within one stand a silent person's arms barely move: with a single stand above each clip, the body motion gate read the forearms of a 90 s idle as not moving.
5. **The player is unchanged.** `BodyCapturedBase` plays the local library as it plays the built-in one, and the walk is the same 100STYLE walk. The player measures the arms' hang from a library's own stands, and the local ones hang 0.2 degrees closer, so a walk with the local library carries its arms up to that much wider. A run with the built-in library is byte-identical to one before this change.
6. **Nothing made from the local library is published.** No clip, frame or trace of a run that played it goes into a commit, a pull request or an issue. Readings taken from such runs, such as the tables below, are not the data.

## The local library

Eleven idle clips at 15 Hz, 12.7 to 122.6 s each, 617 s in all, each also played mirrored, and the eight strides of the built-in walk. The clips' mean pelvis offsets run from 0.17 to 0.94 half ankle spacings toward the right foot, and a clip holds the weight shifts the actor made in it. The file is about 1.1 MB.

After the solve, the pelvis and the trunk move slower than in the takes and faster than in the silent stands:

| Mean speed | 100STYLE stands | Relaxed takes as captured | Local library |
| --- | --- | --- | --- |
| Hips, degrees a second | 1.3 | 6.7 | 3.5 |
| Trunk above the hips, degrees a second | 2.3 | 6.4 | 3.3 |
| Neck and head, degrees a second | 2.6 | 21.6 | 4.4 |
| Pelvis side, half ankle spacings a second | 0.03 | 0.18 | 0.15 |

The trunk angles are measured from the `Still_0` take, in which the actor stands still. Against it, the relaxed stand carries the pelvis tipped back and the upper chest about 10 degrees forward, which the rig takes on as a slight slouch.

## Measurements

Every reading is a headless `qa:motion3d run` at seed 1 unless a row names another, with `--captured local` against the built-in library. No reading here is a verdict on how she looks; the owner's eye is.

The stand, in the `idle` scenario for 60 s. The pelvis side is in half ankle spacings toward the left foot, from the 5th to the 95th percentile of the run. The lines are the tilt of the line between the hip joints and of the line between the shoulder joints. A shift is the pelvis passing from beyond 0.3 on one side to beyond 0.3 on the other.

| Rig | Pelvis side | Hip line, degrees | Shoulder line, degrees | Shifts |
| --- | --- | --- | --- | --- |
| Built-in library, all six rigs | -0.24 to 0.23 | -4.3 to 4.3 | -1.5 to 1.6 | 1 |
| Ellen | -0.77 to 0.78 | -7.3 to 8.9 | -7.9 to 13.7 | 7 |
| Aemeath | -0.90 to 0.94 | -7.3 to 8.9 | -7.4 to 13.5 | 7 |
| Elysia | -0.89 to 0.93 | -7.3 to 8.9 | -7.9 to 13.3 | 7 |
| Vivian | -0.76 to 0.77 | -7.3 to 8.9 | -7.9 to 13.7 | 7 |
| Carlotta | -0.90 to 0.95 | -7.3 to 8.9 | -7.7 to 13.6 | 7 |
| Chisa | -0.89 to 0.93 | -7.3 to 8.9 | -7.9 to 13.8 | 7 |

Other seeds give 6 shifts (Ellen, seed 2) and 5 (Aemeath, seed 3) in the same 60 s.

`--clearance`, the share of frames in which an arm passes through the body or clothing, built-in to local:

| Rig and scenario | Pierced frames |
| --- | --- |
| Ellen, Aemeath, Elysia, Vivian, Carlotta: `idle` | 0.0 % to 0.0 % |
| Chisa: `idle` | 8.0 % to 19.1 % |
| Ellen: `speak` | 0.2 % to 0.2 % |
| Ellen: `idle-acts`, seeds 1, 2 and 3 | 4.4 %, 0.3 % and 0.2 % to 11.6 %, 1.6 % and 3.6 % |
| Ellen: `sleepy-no-clip`, seeds 1, 2 and 3 | 17.9 %, 10.4 % and 0.0 % to 20.4 %, 65.1 % and 0.1 % |

The wider stand costs clearance where a rig's clothes are wide at the hip. On Chisa the forearm and the hand cross her jacket for longer, as they already did with the built-in stand. Without the arms' correction for the chest's lean the same run read 37.4 %, and with only its outward half 20.1 %. On Ellen the hip moves her skirt under the hanging forearm: with an act or the sleepy posture on top, the forearm sits in the skirt for longer, in one run for 78 s on end, about 0.34 model units deep on a rig 20 units tall. One seed says little: a build whose clips started 0.1 s later read 1.1 % and 9.4 % at seed 1 of the same two scenarios. The performer's own clearance check does not see this. No run lost a clear arm pose: the 19 runs with the local library, on the six rigs' `idle`, two more seeds of it, Ellen's `walk`, `speak`, `idle-drive` and `emotions`, three seeds each of her `sleepy-no-clip` and `idle-acts`, and Chisa's `walk`, all exit 0.

`lab:motion3d gate` on Chisa's 90 s idle fails the same four lines with either library: the two forearm-to-hand chains, the finger coverage and the two hands' correlation.

`lab:motion3d realism` was not read. Its idle pool holds ZeroEGGS takes, so a run that plays a library solved from ZeroEGGS would be ranked against its own source.

With the built-in library, `qa:motion3d diff` of Chisa's 90 s idle against the same run at the commit before this change prints `IDENTICAL` for every block.

A production build of the module that reads the local library (`vite build` in production mode, on a checkout that holds the file) is 6 kB and holds no clip; the same build under a development environment holds the whole 1.1 MB library. In the running development app with Chisa, the scene's body read a support of 0.69 to 0.76 for 20 s, which is her weight parked over one foot.

## Consequences

- The stand in a development build is asymmetric: weight over one leg, the free hip dropped, the shoulders tilted against the hips, and real weight shifts at the actor's own pace.
- An installed release still plays the built-in stand. Playing a local library there needs a way to import one at run time, as models are imported; that is not built.
- The local library has to be built on each machine that should play it, from a copy of both datasets.
- Evidence for motion that plays the local library is numbers and local files, not attached clips.
- A rendered QA run starts a development build, so on a checkout that holds the file it plays the local library.

## Not met

- The rig stands at its bind stance width, which is narrower than the capture's 0.39 to 0.45 leg lengths, so the pelvis travels less far than the actor's did.
- A clip holds several weight shifts, so Natural's shift rate now sizes only the chance that the next clip stands on the other foot, not the shifts inside a clip.
- A hanging arm does not give way to the hip that moves under it. On Chisa the arms cross her jacket in 19 % of idle frames, against 8 % with the built-in stand, and on Ellen the forearm crosses her skirt in more frames of the act and sleepy scenarios (three-seed means of 5.6 % against 1.6 %, and 28.5 % against 9.4 %). The fix belongs in the performer's arm clearance, which passes every one of these runs.
- The actor shifts his weight 5 to 7 times a minute, as a speaker does. A silent stand may want fewer.
- All stands come from one male actor. The slouch against the still take is his.
- The talking base, the idle acts and the walk are unchanged.
