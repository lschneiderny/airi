# @proj-airi/qa-tools

## Character behavior inputs

The motion QA bridge reads shared behavior from `settings/character-behavior`.
`configure` accepts `cursorAttention`, `chatAttention`, `touchReactions`,
`idleActivities`, and `heldEmotions`; these affect the shared document. The
Live2D-only `screenLean` input replaces `screenAwareness` and changes placement
without changing chat attention. State replies expose all four behavior
switches and screen lean separately. `configure.driver` accepts `natural`,
`universal`, and `magic` for Live2D, or `natural` and `classic` for MMD. MMD
changes go through its realisation settings document command. A driver the loaded
renderer does not support is rejected; state replies report that renderer's driver.
Default headless scenarios keep their
existing settings and motion inputs.

## Purpose

This private, Node-only package runs repository QA checks: headless body motion for MMD (`qa:motion3d`) and Live2D (`qa:live2d-rig`), rendered Electron app sessions, desktop stage gates, and perf reports. Motion quality scoring, LLM evaluation, and the character-state simulator are in [`@proj-airi/lab-tools`](../lab-tools/README.md). Product packages must not depend on it.

Body-motion contracts live under `src/t2-3d/`: `scenarios.ts` exports the
deterministic `motion3dScenarios`, and `read-trace.ts` exports `readTrace(path)`
and `parseTrace(input)`. Both return `{ trace, rot, root, channels }` with the
validated header and decoded float32 blocks. `MotionTraceRefusal.name` identifies
structural refusals; these inputs are never scored.

Every scenario but `sleepy-no-clip` (100 s) warms up for 10 s. At their default 60 s scored duration,
`idle` has one observation marker, `gaze-shift` repeats shuffled targets at
15, 40 and 80 degrees to both sides, held for a seeded 3 to 5 s, returning
forward for a seeded 2 to 4 s between targets (18 cues at seed 1), and `touch`
has ten pokes.

`speak` is timeline version 2 (recorded as `scenarioVersion` in the trace
source detail); version-1 speak traces, with twelve peaks at fixed 20/40/60/80 %
positions, are no longer its reference. Version 2 has three 8 s utterances with
five labelled peaks each (fifteen per run), spaced by seeded gaps of 0.9 to
1.5 s, with strengths of 0.35 to 0.95 (the peak's voice level). Each utterance
runs at one of the energies 0.45, 0.65 and 0.85 in seeded order, returning to
0.5 after it. During one seeded utterance a chat panel 25 degrees to a seeded
side and 10 degrees down shows half a second earlier and unfolds a reply, so
Natural reads it for the quarter second before she answers, until talking
ends the read. No emotion pulse is sent.

`talk` (talk, 60 s, version 1) is the scenario talk is measured on. `speak`
holds a constant level of 0.1 under five 80 ms peaks, which no voice sounds
like through the app's lip-sync: its level, its silences and its onsets are
all outside what recorded voices read. `talk` speaks in turns whose mouth
level is synthesized from facts of recorded voices as the app's lip-sync reads
them (`TALK_VOICE` in `src/t2-3d/scenarios.ts`): voiced runs and silences of
measured lengths, and in each run peaks at measured gaps and levels with
measured dips between them. A turn's length is drawn from the lengths of saved
model replies (`TALK_TURN_SECONDS`), and 3 to 6 s of silence lie between
turns. It sends no activity cue, so between turns she is in idle mode, not
listening. It labels no peak, so `gesture-timing` does not judge it. It sets no
energy or mood, so `--energy` and `--mood` hold for the whole run, and it
shows no chat panel. [Talk against talking people](../lab-tools/docs/motion3d/talk.md) says how the facts are fitted and
what the voice is held against.

`speak-phrases` (talk, 60 s, version 1) is for visual review of speech
gestures; no report judges it. Its utterances have two to four phrases, each
with two to four labelled peaks 0.55 to 1.0 s apart at strengths of 0.35 to
0.95, the phrases 0.5 to 1.1 s of silence apart (speaking goes on, the voice
level drops to 0), and 2.5 to 5 s of silence between utterances. It sets no
energy or mood, so `--energy` and `--mood` hold for the whole run, and a calm
and an excited run of one seed say the same words.

`gesture-under-clip` (talk, 30 s, version 3) exercises clip ownership with a
programmatic clip, never an asset. Every time follows from the timeline by one
rule for every seed: utterance A at 0.5 s (energy 0.85, five peaks); a clip
that claims the right arm and fingers 50 ms after the A peak nearest 3 s with a
0.25 s fade-in; a body poke 50 ms after the A peak nearest 5 s, inside A's
gesture unit; utterance B at 8.5 s (10 s, six peaks) while the clip holds; the
release 1.5 s after B ends (20 s) with a 0.3 s fade-out, when no gesture unit
can run; utterance C at 22 s (7 s, four peaks); and a second claim 50 ms after
C's first peak, released 50 ms after its third while C's unit runs. Which
arm a gesture unit takes is the gesture layer's seeded choice, so the ownership
criterion pools seeds 1 to 6. The clip keys
the rig's right shoulder, upper arm, elbow, wrist and finger bones with a raised
pose and a 0.2 Hz, 3 degree sway, is registered with the body and the frame
pipeline like an app clip, and plays on the runner's mixer.

The runner hosts one character mind for its stage, as the app does: Natural's
idle and cursor reports go to it, and so do the `emotion`, `gesture`, `touch`
and `idle-play` cues, a chat unfold, and the presence of an `activity` cue
with `away`. Each reaches the mind through the app's
`StagePerformanceConductor`, as the motion lab's devtools would send it: an
emotion at its band's nominal intensity, a gesture with its count, a poke at its
region-relative point, and a pet from its start to its end, holding the start
cue's hand. The conductor performs every intent of the mind's answer through
its one dispatch (`perform`) on the run's scene (`src/t2-3d/runner/stage.ts`),
the app MMD scene's own `MMDStagePerformer`
(`@proj-airi/stage-ui-mmd/composables/mmd/stage-performer`). It keeps the mind's
away, settle and attend answers and the pet grant. The runner builds its body,
trace sampler and stages through the stage assembly of `stage-ui-mmd`
(`MMDStageAssembly`, `@proj-airi/stage-ui-mmd/composables/mmd/stage-assembly`),
whose frame calls the performer's `direct` and `answerErrands` and, from the
`natural` stage, `advanceNatural`, with the run's world in place of the stage
world.
So the mind decides each episode as in the app: an emotion's jittered
intensity, its gesture and mood dose, or nothing for a repeat; a poke's
surprise, dose and attend window; whether a pet is granted; a chat unfold's
read and approach. The trace records each cue when it is applied, whatever the
mind answers. As in the app, the scene holds the emotion the mind decides with
an episode, so Natural's hold layer shows it; it starts Natural from the mind's
mood and stamps the mind's refractories. It has no expression files and no
speech turns: a `voice` cue drives Natural's voice input, not the conductor's
speech events. The runner requests no clip or tool, so no refractory is armed.

Cue kinds beyond voice, gaze, emotion, gesture, touch, goal and activity:
`energy` sets the user energy handed to Natural and the body (0.5 until set),
`chat` shows or hides the chat panel (a head-width point, as the gaze cursor)
and may unfold a reply, which the runner sends its character mind, and `clip-claim` and `clip-release` start and end the
runner's clip as the app's upper clip layer, with that layer's smoothstep fade
(0.25 s in, 0.3 s out, `@proj-airi/stage-ui-mmd/composables/mmd/layer-fade`). Each is labelled in the trace as a `marker`.
Gaze cursors are three head widths away: x is `3*sin(yaw)`, y is `3*sin(pitch)`;
the cue type documents how to recover angles for the world target.
While a cue holds a cursor, the runner circles it around the target by one
degree of visual angle at 1 Hz, as a hand resting on the mouse does. Natural keeps its
cursor attention only while the cursor moves, so a cursor held perfectly
still would lose her gaze after about a second and a half, as it does in the app.
`performance` (version 1) is the controlled 30 s scene of [spec 365](https://github.com/lschneiderny/airi/issues/365),
after a 10 s warm-up. She notices something to her right at 2.25 s, leans in, starts a walk of 6.8 leg lengths at
4.25 s, glances back at the viewer around 8 s, and turns to face the viewer as she stops (the walk's own arrival
turn). A questioning tilt follows at 15 s, then three phrases from 17.4 s and a nod at 28.3 s. Seed 1 gives the reference timing. The seed varies the glance and the performer's own choices.
Its three looks are directed: each holds a fixed point relative to the character through travel until the next gaze
cue, and the trace marks each with a `directed-look` marker. Only the runner supplies this override; the app has no
such look. `performance-attention` sends the same cues with the looks as ordinary held cursors, so Natural's attention
and travel arbitrate them as in the app. Speech uses a synthetic level envelope with silent pauses. The recording
contains no audio.

```bash
pnpm qa:motion3d run --scenario performance --seed 1 --out .temp/qa/performance
pnpm qa:motion3d run --scenario performance-attention --seed 1 --out .temp/qa/performance-attention
```

`--model <pmx>` runs another rig than the one `AIRI_QA_MMD_MODEL` names. For a body preview use `pnpm lab:motion3d clip .temp/qa/performance --model "$AIRI_QA_MMD_MODEL" --window 10:40 --pose trace --camera progress --out .temp/qa/performance.mp4`;
the window is on the trace clock, so the scored take is 10 to 40. `capture` in place of `run` also records the
simulated skeleton for textured replay.

`pnpm qa:motion3d timeline <run> [--from <s>] [--to <s>]` prints a run's events and every heel strike in the window
on the scored clock, as one JSON object. Each strike carries its time on the trace clock (`traceT`, for `frames` and
`clip` windows), the other foot's next lift-off, the landing foot's largest error over its swing (`landingError`,
from the `feetErrorL` and `feetErrorR` columns; null in a summary without them), the largest error of either foot
over the same frames, and the contact-point skate from the strike to the frame before that lift-off (peak and sum).
It exits 2 on a usage error or an unreadable run.

`walk` (version 3, goal 4) defaults to 60 s, every goal at walk urgency (0.6): a leg to
+19.5 leg lengths at 0.5 s (about 22 s of walking, enough for three 10 s gate
windows), back to the left toward +8 at 28 s, a goal behind her at +19 at
33 s while she walks left (she brakes and turns around through 180 degrees),
then short legs to +16 at 45 s and +19 at 54.5 s; a last goal to +16 at 64 s
fires only in longer runs. Each cue but the turn-around comes at least 2 s after
the previous leg's arrival turn ends (measured on version 2), so slower starts
and stops keep every turn: 8 turns in 60 s (the gate's `gait.headLeadMs` needs
8 turn episodes), which `walk-form` checks at report time. Only a seeded
`observe-walk` marker depends on the seed. Versions 1 and 2 are no longer
selectable; `qa:stage capture --scenario walk` replays the same version 3 goals.
`settle` (version 1, walk class) defaults to 30 s: `walk`'s cues before the
hold, then a `hold` cue 4 s before the end. From the hold on, the runner's
`hold` pose stage, last in the pose stages and present only in a scenario with
a `hold` cue, keeps every bone that no simulated body owns, and her place on
the ground, where the hold found them, so only hair and cloth still move. The
hold stops her wherever the walk has her. A `settle` run with `--secondary`
reports rest jitter; see [Secondary motion](#secondary-motion).
`jump` (version 1, idle class) defaults to 30 s, accepts no less than 11 s,
and needs no clip: a `hold` cue at 0 s holds her still, then two `hold-turn` cues 5 s apart end 5 s
before the run does, at 20 and 25 s in a 30 s run. A `hold-turn` cue turns the
held upper body (`上半身`) that many more degrees about its own Z axis in one
frame and holds it there, with no physics reset: 5 degrees, then 25. It
records a `hold-turn:<degrees>` marker and needs an earlier `hold` cue. Only a
seeded `observe-jump` marker depends on the seed. A `jump` run with
`--secondary` reports how hair and cloth settle after each turn; see
[Secondary motion](#secondary-motion).
`walk-mood-arc` (version 1, walk class, for visual review of walk styles) defaults
to 150 s, also its cap: `walk`'s long first leg, 0 to +19.5 leg lengths, walked
out and back once every 30 s at walk pace, while `mood` cues (the mood the body
reads, as `--mood` holds one; recorded as `mood:<valence>,<arousal>,<tension>`
markers) and `energy` cues move halfway through each leg from calm to happy,
sad, angry, tired (energy 0.05) and calm again, so every change eases in while
she walks. A `mood` cue replaces `--mood` from its time on. `lab:motion3d report
walk-style` measures it; its frames and clips replay it like any scenario.
Touch is reported only and has no human reference.

Three scenarios serve visual review of the emotion and touch layers and feed no
gate or report. `emotion-bands` (version 2, emotion class, 200 s, also its cap)
pulses every emotion but neutral as a clear pulse and, 18 s later, as a strong
one, in a seeded order, one pulse every 9 s from 1 s, each labelled
`s<seed>-<emotion>-<band>`. The next emotion's clear pulse sits between an
emotion's two pulses, because the runner's mind habituates a new episode of the
emotion it showed last within 15 s; version 1's strong pulse, 9 s after the
clear one, came out as a clear episode. `touch-sides` (version 1, react class, 50 s, also its
cap) pokes the head on her left and on her right, the body on her left, on her
right and low in the middle, 6 s apart from 1 s, then pets her head on her left
from 31 s and on her right from 39 s, 4 s each; touch x runs from the viewer's
left to the viewer's right, as the stage reports it, so +x is her left. Only a
seeded jitter of each place depends on the seed. `emotion-compose` (version 1,
emotion class, 50 s, also its cap) pulses love and angry 2 s into two 7 s
utterances at 1 s and 10 s, then walks to +8 leg lengths at 20 s with happy
pulsed 3 s into the leg, and back to 0 at 34 s with surprised 3 s into it.

`sleepy-no-clip` (C004 of goal 4, idle class) assigns no stance clip. Its
100 s warm-up puts the director's idle-to-sit time, 120 s after load, at 20 s
of scenario time; the user goes away at 40 s (an `activity` cue with `away`,
recorded as `mode: away`), returns at 80 s with her still in idle mode, and
input becomes `listening` at 90 s. It
defaults to 120 s and is the only scenario that records `stance:<reason>`
markers, one whenever the stance director's reason changes, from the first
frame (`recordStance`); the other scenarios do not, so their traces are
unchanged. Version 2 sets the QA idle drive `qa-neutral-day-away`, so the idle
scheduler falls asleep 12 to 30 s after the away cue and reports it. Version 3
puts 10 s of idle mode between the return and `listening`, so the character
mind's gentle wake on the return ends the sleep, with its glance at the camera.
In version 2 the return came as `listening`, a mode that claims her, which
released the sleep in the same step and left the wake nothing to do.

`idle-drive` (C001 of goal 4, idle class, version 1) is the `idle` timeline with
the QA idle drive `qa-neutral-day` (neutral mood, daytime, the user present and
inactive), so the character mind decides her idle acts over the run; it defaults to
60 s and accepts up to 600 s. `idle` itself sets no drive and stays the base idle
that `gesture-timing`, `ownership` and the gate's idle class score.

`idle-acts` (idle class, version 1) asks the character mind to play each whole-body idle act in turn, as the motion
lab's buttons do: a stance shift at 2 s, a shoulder roll at 7, a hair tuck at 15, a sigh at 21, a second stance shift
at 28, a yawn at 33, a clasp at 41, a stretch at 53, an arm swing at 61, a second hair tuck at 68, a zone-out at 74
and a look-around at 95 (`IDLE_ACT_CUES`), each recorded as a `play:<act>` marker beside the scheduler's own
`idle:<kind>:<start|end>` reports. Its QA idle drive `qa-cued-acts` is `qa-neutral-day` at rate 0, so the scheduler
starts nothing itself and the seed draws only each act's shape. It defaults to 105 s, also its cap, so it ends before
the 120 s of idle mode after load that settle her in, and every act plays standing. Use it to compare the acts before
and after a change; it does not replace `idle-drive`, which judges the scheduler's own pacing.

`idle-self-touch` (idle class, version 3) does the same for the self-touch acts of the idle variance plan (family A):
a hand inspect at 2, 9, 16 and 23 s (`IDLE_SELF_TOUCH_CUES`), so the seed draws both of its hands, curled and flat,
then an eye rub, a cheek scratch, a lip tap, a thigh drum, a nape scratch and a head rub twice each, 6 s apart from
30 s. It uses `qa-cued-acts` and defaults to 102 s, also its cap, which fills the time before she settles in. Version 1
cued only the hand inspects; version 2 added the four acts before the two behind the head.

`idle-hands` (idle class, version 2) does the same for the hands-together acts: a hand rub, a hand wring, a thumb
twiddle, a clap, a push stretch and a wrist glance, twice each, 6.5 s apart from 2 s (`IDLE_HANDS_CUES`). It uses
`qa-cued-acts` and defaults to 80 s, also its cap. Version 1 cued only the three acts at the clasp.

`idle-postures` (idle class, version 5) asks for the held postures (`IDLE_POSTURE_PLAYS`) and ends each one each
way. The character mind settles her in after 120 s of idle (110 s of scored time) and starts the count over at every
emotion, so the emotions come last. The first settle, marked `rest:rest`, ends the clasp (`clasp-hold`) from 92 s; the
plays at 114 and 116 s, asked for while she is settled, are refused, and speech at 118 s stands her up. Speech ends the
clasp from 128 s at 138 s and the contrapposto from 148 s at 158 s. The second settle, 120 s after that speech ends
(281 s), ends the contrapposto from 262 s. A happy at 290 s gets her up, and emotions end the clasp from 304 s at 314 s, the
contrapposto from 328 s at 338 s, the hands on hips (`hands-on-hips`) from 352 and 376 s at 362 and 386 s, and the hands
behind the back (`hands-behind`) from 400 s at 410 s (`IDLE_POSTURE_EMOTIONS`). Each play waits out the emotion before it
and its 13 s arm posture, and the emotions are 24 s apart, so the mind never habituates one into an episode without the
gesture that ends a posture. Each of those postures starts on its play and has one `idle:<kind>:end`, at the step of the
cue or settle that ends it. It uses `qa-cued-acts` and defaults to 420 s, also its cap. Version 1 cued only the held
clasp, version 2 added the contrapposto and version 3 the hands on hips. Version 4 cued the emotions first; since each
emotion starts the mind's settling over, neither settle came and no play was refused, so version 5 moved them last.

`idle-scripted` (idle class, version 1) does the same for the acts the performer plays from phase tables (the idle
variance plan's families C, F and H: side bend, neck stretch, shake out, look up, outfit look, shoulder look, fly
follow and head shake): each once from 2 s, 6.5 s apart, and the neck stretch and the shake out a second time so a seed
can draw both of their variants (`IDLE_SCRIPTED_CUES`). It uses `qa-cued-acts` and defaults to 68 s, also its cap.

`music` (CM5 of the character mind roadmap, idle class, version 1) is the `idle`
timeline with the QA idle drive `qa-neutral-day`. The scenario also sets `music`, so the runner sends its
character mind `{ kind: 'music', playing: true }` before the first frame and
records `music: true` in the trace source detail; the mind may then draw her
groove (the `sway` act). The stimulus draws nothing, so the idle stream's seed
does not move. It defaults to 60 s and accepts up to 600 s; a sway is rare, so run it at 600 s
and check for an `idle:sway:start` marker.

`music-beat` (CM5b, idle class, version 1) is `music` with a detector's beats
at 120 BPM (`beats: { bpm: 120, jitterSeconds: 0.02 }`). `scriptBeats` computes
them from the run's seed on a seed layer of their own: one beat in ten missed,
one extra off-beat in ten, each arrival jittered by up to 20 ms, and each
interval the exact spacing of the detected beats, as the detector measures it
on the audio clock. From the first warm-up frame the runner hands each beat to
the conductor's `beat` at the frame it arrives, as the app's stage does,
records the scripted tempo as `beats` in the trace source detail, and records
each `groove-lock` observer event as a `groove:lock:<beats per cycle>` marker.
The beats draw nothing, so a seed draws its sways at the same times as in
`music`.

`emotions` defaults to 120 s: six clear pulses and two placebos, spaced 12 s
apart in the first 100 s, then all five cue gestures in seeded order in the last
20 s. With `E = PERFORMANCE_EMOTIONS`, `k = (seed - 1) mod 6` and
`p = floor(k / 2)`, rotate E by `3p` and take its first half for even k or
second half for odd k. Run seeds 1 to 6 and score them together with `pnpm lab:motion3d gate`: each emotion
then has exactly three trials, with twelve placebo trials. Higher seeds repeat
the sets with different seeded orders; every trial id includes its seed.
Shorter runs truncate trials and do not carry this pooling guarantee.

### Run tools

Commands that read stored run directories and judge nothing. Scoring, rendering, and batch tools for runs are in [lab-tools](../lab-tools/README.md). Each replaces a
check that reviewers wrote by hand during motion tuning and that went wrong at
least once.

| Command | Purpose | When to use | When not to use |
| --- | --- | --- | --- |
| `pnpm qa:motion3d diff <base run> <tip run> [<base run> <tip run>...] [--allow-mismatch scenario,seed,model,length]`, or `diff <base folder> <tip folder>` | Is the motion identical? Compares the traces block by block (`header`, `rig`, `detail`, `rot`, `root`, `channels`, `events`) and prints IDENTICAL or DIFFERENT per block. Where a frame block differs, it prints the first differing frame and its time, and the largest difference: for `rot`, the largest turn between the two rotations of one bone in degrees, with the bone and time. Only `source.gitSha` and `source.dirty` are ignored, because they name the commit. Two folders are matched by run directory name. A pair that differs in scenario (id, class or `scenarioVersion`), seed, model (`rig.assetSha256`, or `rig.id` without a hash) or scored length is REFUSED unless `--allow-mismatch` names the field. Exit 0 when every pair is identical, 1 when one differs, 2 on a refusal, a run present in one folder only, an unreadable trace or a usage error. A trace recorded before walk goals carried an urgency has `pace` in its `goal` events and is refused as `trace-shape`; this includes rendered captures, whose scene records a goal on its first frame, so record such a base again. | Proving that a change left a run's motion byte-identical, or finding where and how much it changed. | Judging whether a change is good: a difference is not a fault, and identity says nothing about quality. |
| `pnpm qa:motion3d affected <base commit> <tip commit>` | Does a change touch motion? Answers whether any file the headless runner loads changed between two commits, from the runner's real import graph at each commit (read from git objects, no checkout): roots `src/t2-3d/runner/run.ts` and `src/t2-3d/runner/arguments.ts`, followed through static imports and re-exports, side-effect imports, literal `import()` and `new URL(..., import.meta.url)`, relative files and `@proj-airi/*` workspace exports (every condition of an `exports` entry counts). Type-only imports are left out because they are erased. Exit 1 AFFECTED: a changed file is in either commit's closure, or a `package.json` that owns a closure file changed in anything but `scripts`, or a `tsconfig*.json` beside one (or at the root) changed; the changed closure files are listed. Exit 0 NOT AFFECTED: none of that, both closures complete. Exit 2 CANNOT TELL: a computed `import()`, an import that does not resolve to a file of the commit, a missing root, or a changed `pnpm-lock.yaml`/`pnpm-workspace.yaml` (dependency versions may differ), without an affected file; also a usage error. Limits: files read through `fs` at runtime are not followed (the runner reads only dependency `package.json` versions that way), and a change in a closure file is AFFECTED even when it cannot change motion (the `frames` observer commit 7920da8b2 is AFFECTED: the command does not prove a runner change neutral; `diff` of stored runs does). Use it in landing checks to skip motion identity runs for changes that touch no runner file; run them when it exits 1 or 2. |

## Usage

Run `pnpm qa:doctor` first. It checks whether the current worktree can produce meaningful results and does not repair the environment.

Every root `qa:*` script runs its entry directly with `node --import tsx`, from the repository root. Run a script as `pnpm --silent qa:<tool>` when its output must contain nothing but the tool's own lines.

| Command | Use |
| --- | --- |
| `pnpm qa:setup cubism [--force]` | Download Cubism Core for the desktop app without opening a window. Skip present copies; `--force` downloads again. |
| `pnpm qa:setup store` | Link `.temp/qa` to this checkout's folder in the [QA store](#qa-store), or repair the link. |
| `pnpm qa:doctor [--json] [--warm]` | Check Node, pinned pnpm, temporary directory and compile cache space (`temp-space`), installation, built packages, Cubism Core, Chromium, the Live2D rig directory (`AIRI_QA_RIG_FORBOOTH`) and MMD model file (`AIRI_QA_MMD_MODEL`), the [QA store](#qa-store) link (`qa-store`), and conflicting Electron processes. `--warm` runs the stage-ui browser warm-up. |
| `pnpm qa:live2d-mind act [--mode idle] [--seconds 300] [--seed 1] [--rig <folder>] [--play <act>@<seconds>]... [--out <dir>]` | Run a headless Live2D rig with the production character mind deciding idle acts, paired with the base idle on the same rig and seed, and print each start's origin, timing and rig output. See [Live2D idle acts through the mind](#live2d-idle-acts-through-the-mind). |
| `pnpm qa:live2d-mind pace [--seeds 1-100] [--minutes 10] [--modes idle,watching] [--rig <folder>] [--out <report.json>] [--compare <report.json>]` | Run the mind's idle pacing over many seeds and modes and report starts, distinct acts, waits and short repeats; `--compare` sets an earlier report beside it. See [Live2D idle acts through the mind](#live2d-idle-acts-through-the-mind). |
| `pnpm qa:take --model <path> --out <new dir> [--watch 300] [--idle 300] [--seed 1]` | Record one unforced session of the real app at desktop size, watching then idle, with only desktop input controlled, and write its uncut video, timeline and review sheet. See [Desktop takes](#desktop-takes). |
| `pnpm qa:live2d-rig [--emotion angry] [--band strong] [--seed 1] [--out <trace.json>]` | Run one 10 s emotion trial through the Natural driver on the headless ForBOOTH rig and Cubism Core, and print the samples, moving channels, trace hash, and speed. Set `AIRI_QA_RIG_FORBOOTH`; set `AIRI_QA_CUBISM_CORE` when the core is not at the checkout's default path. See [T2 status](#t2-status). |
| `pnpm qa:live2d-rig --idle <seconds> [--rig <folder>] [--pep 0] [--hz 60] [--seed 1] [--out <trace.json>]` | Run Natural's idle on a headless Live2D rig with mesh deformation and print how the picture moved, in % of model height. `--rig` measures a rig folder other than ForBOOTH. See [Live2D idle on screen](#live2d-idle-on-screen). |
| `pnpm qa:live2d-rig --controls [--rig <folder>]... [--hz 60]` | Check on each rig that the head anchor follows a head turn and not the mouth, eye direction, or blink, and print each rig's coverage gaps. See [Head controls](#head-controls). |
| `pnpm qa:motion3d clearance (--models <dir> \| --list <file>) --out <new dir> [--scenarios idle-drive,speak,walk] [--seconds 40] [--seed 1] [--parallel 1-3] [--compare <clearance.json>] [--fail-above <share>] [--solver bullet\|secondary]` | Measure how often the arms pass through her body and clothing on every model of a folder or list, and compare two sweeps rig by rig. See [Arm clearance](#arm-clearance). |
| `pnpm qa:motion3d secondary --list <file> --out <new dir> [--solver bullet\|secondary] [--backend <label>] [--parallel 1-2] [--compare <secondary.json>]` | Run the secondary solver's gate runs on every model of a list on either backend and write their measures, cost and performer digests; with `--compare`, judge them against a Bullet sweep. See [Gate sweep and the Bullet baseline](#gate-sweep-and-the-bullet-baseline). |
| `pnpm qa:motion3d secondary-replay (--model <pmx> [--label <name>] [--recording <run dir>] \| --list <file>) --out <new dir> [--recipes <id,...>] [--rates 30,60,144]` | Replay one 60 Hz walk recording through the frame pipeline and the secondary solver's service at 30, 60 and 144 Hz, through stalls, a pause, seeks, a cut, a mixer wrap and teleports, and report each update and the differences from 60 Hz. `--span scored` replays the whole scored span and `--mesh` reads the skinned mesh. See [Secondary motion at other rates](#secondary-motion-at-other-rates). |
| `pnpm qa:motion3d secondary-baseline run --list <rigs.tsv> --out <dir> [--rigs <label,...>] [--stages native,rates,transitions] [--parallel 1-3] [--retry-failed] [--candidate]`, `pnpm qa:motion3d secondary-baseline judge <dir> [--limits <file>] [--reference <judgement.json>]` | Run and judge the #337 secondary motion baseline. See [Secondary motion baseline](#secondary-motion-baseline). |
| `pnpm qa:motion3d secondary-gate --solver <secondary.json> --bullet <secondary.json> [--clearance <clearance.json> --bullet-clearance <clearance.json>, once per seed]` | Judge a solver sweep against a Bullet sweep per rig, run and measure. See [The cutover gate](#the-cutover-gate). |
| `pnpm qa:host smoke [--xwayland] [--expect-idle verified\|unverified] [--expect-backend <backend>] [--expect-verified <proofs>]` | Launch a temporary Electron profile and compare host signals with the runner's capabilities, then observe idle delivery every 5 seconds for 180 seconds. On Linux, also check the desktop backend and the signals it verifies. |
| `pnpm qa:smoke [--model <path>] [--stage-host window\|desktop] [--expect-host window\|desktop] [--xwayland] [--electron-arg=<switch>...] [--settle <seconds>] [--allow <json>] [--out <dir>]` | Start the app from a fresh profile and fail on any renderer exception, `console.error`, browser error, or main-process error in any window. See [Clean-start smoke](#clean-start-smoke). |
| `pnpm qa:app run --model <path> --say <text> [options]` | Run a disposable experience session: replayed chat and speech, real model import, events, and a screenshot. See [App experience sessions](#app-experience-sessions). |
| `pnpm qa:mcp` | Serve the `airi-qa` MCP server over stdio, so an agent can start the app, chat, screenshot, and read errors through tools. See [Agent MCP server](#agent-mcp-server). |
| `pnpm qa:stage measure --mode <window\|desktop> --port <cdp port> [--seconds 60] [--attempts 3] --out <json>` | Measure the MMD frame budget of a running app in one host mode. See [Stage gates](#stage-gates). |
| `pnpm qa:stage measure --pairs <n> (--profile <dir> \| --model <model>) [--seconds 60] [--settle 10] [--attempts 3] --out <json> [--resume]` | Launch the app once per run and measure alternating window and desktop pairs into one file. `--resume` measures only what an earlier file misses. |
| `pnpm qa:stage measure --mode <window\|desktop> --port <cdp port> --scenario <gesture-walk\|action-preempt> --clip <clip name> [--seconds 12] [--attempts 3] --out <json>` | Play an imported MMD clip over a walk or into one and record the snapshot series. See [Stage gates](#stage-gates). |
| `pnpm qa:stage handoff --model <MMD or .vrm model> [--seconds 120] --out <json>` | Launch the desktop stage on a fresh profile and walk her to another display and back. It needs a session with more than one display. See [Stage gates](#stage-gates). |
| `pnpm qa:stage gate <json> [<json>...] [--require <gate id>[,<gate id>...]]` | Judge stage evidence with `stage-walk-skate`, `stage-arm-penetration`, `stage-frame-budget`, `stage-gesture-walk`, `stage-action-preempt`, and `stage-handoff`. |

Exit code 0 means the requested check passed, 1 means a check failed or a run broke, and 2 means invalid arguments or setup; app sessions also use 130 for interruption.

## Linux host session guard

`qa:bench` launches and launched `qa:stage measure` pairs need a calm host. Before each launch they wait up to 30 minutes for one, as `decideHostContended` in `@proj-airi/stage-shared/perf/usage` judges it from load per core, machine CPU use, and CPU pressure (`src/host-quiet/`). `qa:stage` logs a host wait when it starts and once a minute, with what it waits for, the reading, and the time left.

On Linux, `pnpm qa:smoke`, `pnpm qa:app run` (except `--dry-run`), `pnpm qa:host smoke`, `pnpm qa:stage handoff` and `measure`, and `pnpm qa:kwin-probe` (unless it gets an explicit `--bus`) start only inside a live `pnpm qa:display` session, so their windows and desktop sensors never reach the user's own desktop. Outside one they exit 2 before launching Electron, and the message names `pnpm qa:display run --`. The guard accepts a session only when `AIRI_QA_DISPLAY_SESSION` names it, its systemd unit is active, its env file exists, and the display, bus, and runtime variables match that env file, so a stale export from a stopped session or a hand-set marker is refused. `--allow-host-session` skips the guard for a person who deliberately tests on their own desktop; agents never pass it. Windows and macOS have no QA display and are not guarded. The shared check is `requireQaDisplaySession` in `scripts/dev-tools/qa-display-guard.ts`.

Process discovery is scoped the same way. On Linux, the process listing that the launch check, `trackTree`, and teardown read (`listLiveProcesses` in `src/env/processes.ts`) contains only the processes of the current session: everything in the cgroup of the `airi-qa-display-<name>.service` unit and of its `airi-qa-display-<name>.run-<pid>.scope` units, child cgroups included, plus the caller's own descendants found through `/proc/<pid>/task/<tid>/children`. `pnpm qa:display run` starts its command in such a run scope, so a process the run leaves behind stays visible to the next teardown or launch check of the same session. The listing never runs `ps` or `pgrep` and never walks `/proc` for the whole host. Without `AIRI_QA_DISPLAY_SESSION`, or when that session's unit is not active, it refuses with an error instead of reading the host. macOS and Windows still list every process. In that listing, the launch check and teardown count a process as the worktree's app when its executable lies under the worktree's `node_modules/electron/dist/`, when it is a Chromium helper (`--type=<name>`) whose `--user-data-dir` or `--app-path` lies in the worktree, when it runs the worktree's `electron-vite` with `dev` or `preview`, or when it is `pnpm --dir <worktree> -F @proj-airi/stage-tamagotchi dev*`. Teardown also counts the run's tracked process tree and every process that names the run's profile. `pnpm dev:top` and `pnpm wt` list every host process through their own module, `scripts/dev-tools/lib/processes.ts`, to attribute CPU and memory to worktrees. The two listings stay separate because agent QA must not read the user's processes on Linux, and a merged module would put a host-wide listing one import away from it.

A QA display also keeps the run off the user's audio graph. By default the session has no audio server, so the app, KWin, and the portals are not clients of the user's PipeWire. A run that plays, captures, or screen-shares audio (system-audio lip sync, speech playback checks) starts its session with `pnpm qa:display up --name <name> --private-audio`. That session has its own PipeWire, WirePlumber, and pipewire-pulse, and inside it the null sink `airi_qa` is the default sink: `pw-play --target airi_qa` feeds it, and its monitor source records what the app played. `--host-audio` links the user's own audio sockets for a person who wants to hear the session; agents never use it. See [`pnpm qa:display`](../../scripts/dev-tools/README.md#pnpm-qadisplay).

## Host signal smoke

Run `pnpm qa:host smoke` on Windows, macOS, or Linux X11. On Linux, run it as `pnpm qa:display run -- pnpm qa:host smoke ...` (see the host session guard above). On native Wayland, `--expect-idle verified|unverified` is required: choose the result established by the machine's idle probe. Run `--xwayland` for XWayland.

On Linux, `--expect-backend kwin|x11-ewmh|sway|hyprland|gnome|none` is required, and `--expect-verified` lists the runtime proofs the app must reach, from `foreground`, `cursor`, `geometry`, `keepAbove`, `lock`, `portal` and `audio`. The expected profile is `capabilitiesForHost(host, linuxDesktop)` with those proofs set, so the comparison is exact. A bridge-owned signal may move forward once, from `linux-bridge-starting` through its unverified status to the expected one; a signal that moves back, takes any other status, or ends elsewhere fails. A proof that changes no signal on that host and backend is refused with exit 2, for example `cursor` on `x11-ewmh` or `sway`. Name `lock` only when the session owns a lock source: `qa:display` sessions have no logind seat or ScreenSaver service unless a test starts one.

During the observation on Linux, the smoke gives the verifiers their evidence once each. When `cursor` is expected, it moves the session pointer with `pnpm qa:display pointer` after the second and third samples (to 200,200 and 1000,600). When `foreground` is expected, after the fourth sample it opens a Konsole helper window inside the session and waits up to 20 seconds for the app's foreground sample to leave AIRI, closes the helper, and waits for focus to return to an AIRI window, which fires the window focus event the foreground verifier needs. Pointer moves are desktop input and reset a live idle reading, so runs that do not expect `cursor` get none: on X11 the idle reading is live from the start and must advance across the whole observation. `report.json` `drive` holds a receipt for each step, and a required step that failed or never ran fails the run with `drive-failed`. Every sample records the app's foreground sample as `exeName`, `busy` and `ownProcess`, never the title.

In a headless `qa:display --compositor sway` session, run `pnpm qa:host smoke --expect-idle unverified --expect-backend sway --expect-verified geometry`. The sway backend reports its outputs, so window geometry verifies there. Two limits of that session remain:

- Foreground: the seat has no input devices, so Electron never activates and foreground is never verified. Expecting `foreground` ends with `verification-missing` and `drive-failed`.
- Idle: on 2026-11-09 idle stayed unverified for the whole observation, so the run expects `--expect-idle unverified`.

For native KWin Wayland, include all four proofs established by the regression
run, including keep-above:

```sh
pnpm qa:display run -- pnpm qa:host smoke --expect-idle verified --expect-backend kwin --expect-verified foreground,cursor,geometry,keepAbove
```

The smoke passed with 37 samples in `.temp/qa/20261109-184734-host-smoke`
under `<worktrees>/lsp-t19`. Lock and audio are not listed
because that session did not provide a lock source or run capture.

The command prints a JSON report and saves `report.json` and `app.log` under the reported `.temp/qa/` run directory. Every sample includes its elapsed time, raw host snapshot, idle reading, and resolved performance mode. A live idle sensor must advance; native Wayland may stay unverified with null idle readings or promote once to live and then advance. Runtime hook or foreground binding failures fail the signal comparison and name their reason.

A bridge read that times out under host load (a slow CDP evaluate) is not a broken run. It is listed in `report.json` `missedSamples` with its elapsed time and message, and the next read follows at once. The evaluation sees only the samples that arrived, with its checks unchanged, so the observation must still span 180 seconds. Three timed-out reads in a row, or any other bridge error, end the run as `run-failed`.

Exit codes are 0 for pass, 1 for a failed check or interrupted run, and 2 for refused setup or invalid arguments. SIGINT and SIGTERM stop observation and finish teardown; repeated interrupts leave teardown running. Only Windows parks the cursor before observation. macOS receives no harness input; Linux receives only the evidence steps described above. The smoke refuses a second Electron session in its worktree and always removes its temporary profile after stopping its app tree.

Each entry of `report.json` `failures` is an object with a `code` and a `message`; evaluator failures also name the `signal` and the `expected` and `received` statuses. Codes: `host-mismatch`, `backend-mismatch` (the app reports another desktop backend), `signal-mismatch`, `verification-missing` (a named proof never turned its signal to the expected status, or `foreground` is live but no foreground sample arrived), `drive-failed`, the idle codes, `snapshot-missing`, `observation-too-short`, `refused` (exit 2, nothing launched), `run-failed` and `teardown-failed`.

For failure QA only, `pnpm qa:host smoke --xwayland --expect linux-wayland --expect-backend kwin` changes the expected host without changing the launched backend. It must exit 1 and name `systemIdleTime`. A KWin session run with `--expect-backend sway` must exit 1 with `backend-mismatch`.

Windows live acceptance is [~] for Luke: `pnpm qa:host smoke`. macOS live acceptance is [~] for Luke: `pnpm qa:host smoke`. Use the smoke to verify host delivery; use the motion gates to score character motion.

## Temporary directory space

The `temp-space` doctor row reads `statfs` for the system temporary directory (`os.tmpdir()`) and for the Node compile cache directory: `NODE_COMPILE_CACHE` when set, otherwise the checkout's `node_modules/.cache/node-compile-cache`, which the repository's entry points use by default (see the [dev-tools README](../../scripts/dev-tools/README.md#node-compile-cache)). It warns above 80 % and fails above 95 % of inodes or space, whichever is worse. A filesystem without a fixed inode table, such as btrfs or NTFS, is judged on space only. The row names the temporary directory's subdirectory that holds the most entries, and it warns when `NODE_COMPILE_CACHE` points into the temporary directory: every Node process with that variable writes cache files there, which filled the inodes of a 1,048,576-inode tmpfs on 2026-11-12. Doctor deletes nothing.

## Fresh worktree Cubism setup

Cubism Core is an ignored local asset, not an installed workspace dependency. A new worktree can therefore fail the `cubism-core` doctor check even when the main checkout passes. Run `pnpm qa:setup cubism` from the worktree being checked, then rerun `pnpm qa:doctor`. Setup skips existing copies; `--force` downloads and replaces them.

The desktop app's Vite config (`apps/stage-tamagotchi/electron.vite.config.ts`) registers `DownloadLive2DSDK()` from `@proj-airi/unplugin-live2d-sdk`. Setup calls that package's existing download hook directly without starting the app. The downloader extracts `CubismSdkForWeb-5-r.3` into the app's `.cache/` and copies `Core/live2dcubismcore.min.js` into its `public/assets/js/` tree. The Vite hook keeps its existing behavior; `pnpm install` alone does not invoke it. Doctor remains read-only.

Cubism Core has its own Live2D license; see the root [license note](../../README.md#license-and-credits) and the [local QA license decision](../../docs/ai/adr/2026-10-20-motion-qa-levels.md#t2-license-decision). Do not commit the SDK or rig assets.

## Local QA environment

Put local defaults in the repository root's ignored `.env.qa`, for example:

```dotenv
AIRI_QA_RIG_FORBOOTH="/path/to/rig"
AIRI_QA_MMD_MODEL="/path/to/model.pmx"
AIRI_QA_STORE="/path/to/qa-store"
```

Every `bin/` command that reads QA settings loads this file first or recording their environment. Only `AIRI_QA_*` keys apply, and existing shell variables (including empty values) take precedence. A missing file is silent. Malformed input produces a warning and applies no values; unrelated keys produce warnings and are ignored. Doctor names the source file and loaded keys in its rigs row.

## Pointer platform preflight

Doctor's `pointer-platform` row is OK on Windows. On macOS it is OK when the CoreGraphics pointer backend may post mouse events. The backend is `src/t3/pointer-macos.ts` over `scripts/macos/mac-pointer.py`, run with `python3 -I`. It plays step tables built by `warpSteps`, `moveSteps`, `pressSteps`, `releaseSteps`, and `dragSteps` in global display points, the space of Electron's `screen` and CDP's `screenX`/`screenY`. A warp needs no permission. Posted moves, presses, releases, and drags need Accessibility access for the app that started the QA command, such as the terminal. macOS drops posted events silently without it, so the helper refuses such a table with exit code 3. Doctor's row is then WARN and names that app. Rendered runs without the access warp the cursor through the backend and send button input over CDP.

To drag the character on the desktop stage, plan the drag with `planStageDrag` from `src/t3/stage-pointer.ts` and play it with `playStageDrag`. Pass the macOS backend's warp as the `warp` argument, so the main process's polled cursor and the click-through hit test follow the CDP pointer. A release after a drag reaches the character mind as an `interaction` stimulus with source `drag` and a body `attend` intent, which the bridge `events` command returns.

The director walks to the chat only while a chat window is open and unfolded, because the main process reports the chat's position to the stage only then. A bridge `chat-unfold` event alone makes the mind attend the chat, but the director stays. Open the chat first with `openChatFromStage`, which clicks the controls island's chat button in the stage window as the user does.

On Linux inside `pnpm qa:display run --`, it is OK when the KWin pointer backend is available: `python3` with PyGObject (`gi`), `libei.so.1`, and the nested KWin's `org.kde.KWin.EIS.RemoteDesktop` D-Bus interface. Otherwise the row is WARN and names what is missing.

The KWin backend needs the default `kwin` QA display (with or without `--portals`). The `x11` and `sway` QA display sessions (`pnpm qa:display up --compositor x11|sway`) have no KWin, so the row is WARN there. To place the pointer in any of the three sessions, use `pnpm qa:display pointer <x> <y>`. It plays one EIS move on `kwin` through `scripts/linux/kwin-pointer.py` (run with `python3 -I`), runs `xdotool mousemove` on `x11`, and runs `swaymsg seat - cursor set` on `sway`. `qa:host smoke` evidence steps and `qa:stage handoff` move the pointer this way, and `qa:stage measure` plays its whole pointer circle through the same helper.

- Cursor parking is Windows-only.
- `qa:stage measure` moves the real pointer on macOS, on Windows, and inside a `kwin` QA display. Elsewhere it falls back to CDP pointer moves, which never trigger hit-test readback, so the run is rejected as incomplete.
- On Linux, the desktop stage runs only where the desktop bridge can emulate click-through: KWin or an EWMH X11 session with a supported Electron (`isLinuxStageEligible` in `apps/stage-tamagotchi/src/main/windows/stage/mode.ts`; see the [Linux desktop bridge ADR](../../docs/ai/adr/2026-11-09-linux-desktop-bridge.md)). Other Linux sessions get the classic window, and their polled cursor can stick stale (#2521). See `apps/stage-tamagotchi/src/renderer/pages/index.vue` and the [fullscreen stage ADR](../../docs/ai/adr/2026-10-31-fullscreen-stage-and-locomotion.md).

## Chat and speech replay server

`qa:llm` is a development-only OpenAI-compatible HTTP server for testing chat, ACT cues, tool calls, and speech playback without provider tokens. It uses `node:http`, makes no provider calls, and never launches Electron. It speaks Chat Completions only, so a run does not exercise the Messages API that Claude uses, or Responses.

```bash
pnpm qa:llm serve --script packages/qa-tools/fixtures/llm/example.json --port 0 --log .temp/qa/replay-requests.jsonl
pnpm qa:llm serve --set legacy-2026-10-27-mac-m2 --run-key dolphin3:8b/bench
```

The server prints one JSON ready line to stdout with `ready`, `baseURL`, `model`, `speechModel`, `script`, `entries`, and `log`. The default host is `127.0.0.1`, the default port is `0` (choose a free port), and the default script is the committed example. Relative script and log paths resolve from the calling directory. SIGINT and SIGTERM close listening and active connections and exit 0. Invalid arguments or setup exit 2. Do not expose this unauthenticated server or send it real conversation data: its request log contains complete prompts and tool definitions.

A `.json` script contains an array; `.jsonl` contains one entry per nonblank line:

```json
[
  {
    "content": "<|ACT {\"emotion\":\"happy\"}|>Hello!",
    "usage": { "prompt_tokens": 12, "completion_tokens": 8, "total_tokens": 20 }
  },
  {
    "match": { "regex": "stop|action", "flags": "i" },
    "content": "I'll stop the current action.",
    "toolCalls": [
      { "name": "perform_action", "arguments": { "action": "stop" } }
    ]
  },
  { "content": "The action is finished." }
]
```

Each entry is consumed once. The first unused entry whose `match` matches the last user message takes precedence; otherwise the first unused entry is consumed, even if it has a match. A string `match` is a case-sensitive substring; an object uses `regex` and optional JavaScript regex `flags`. Text content parts in the last user message are concatenated for matching. A preferred later entry does not discard earlier entries. `content` defaults to an empty string and `toolCalls` defaults to an empty array. Tool `arguments` can be a JSON object or a string encoding a JSON object. ACT cues are replayed verbatim, including across chunk boundaries. Invalid scripts and regexes fail before listening.

Tool replies end with `finish_reason: "tool_calls"`. AIRI can then send another request containing the tool result, so include a final text entry after a tool entry. The example's `perform_action` uses `{"action":"stop"}`, which does not require importing a particular animation. To play a clip instead, use an action label exposed for the active model. Provider validation may itself issue a completion and consume an entry; inspect the log and restart the server before a deterministic scenario.

`--set` and `--script` are mutually exclusive. Set mode reads validated `airi.reply-transcript/v1` rows from `packages/lab-tools/model-eval/sets/<id>/transcripts.jsonl`, optionally filters by exact `--run-key`, and replays `reply.text` in file order. It does not replay recorded tools, thinking, errors, or usage. An empty selection fails at startup.

`--chunk-chars N` (default 16, range 1-1048576) splits content and tool arguments by Unicode code point. `--delay-ms N` (default 0, range 0-60000) delays each SSE chunk. Streaming requests receive OpenAI chunks followed by `data: [DONE]`; nonstreaming requests receive a completion JSON object. Exhaustion returns HTTP 409 with the source filename and zero-based next index; malformed JSON or invalid request shapes return 400. Unknown routes return 404 JSON. Browser CORS preflight is supported.

Point AIRI at the `baseURL` printed by this run, including `/v1/` and the trailing slash:

| Setting | Value |
| --- | --- |
| Chat provider | OpenAI Compatible (`openai-compatible`) |
| API protocol | Chat Completions (`chat-completions`) |
| Base URL, both providers | `http://127.0.0.1:<printed port>/v1/` |
| API key, both providers | `replay` (nonempty placeholder; ignored by the server) |
| Chat model | `airi-replay` |
| Speech provider | OpenAI Compatible (`openai-compatible-audio-speech`) |
| Speech model | `airi-replay-tts` |
| Speech voice | Custom voice `alloy` |
| Speech options | SSML off; speed 1; response format `wav` if exposed |

`GET /v1/models` advertises both model IDs. The speech ID includes `tts` because AIRI's compatible speech model discovery filters for that substring. Its provider has no voice catalog, so enter a custom voice ID. `POST /v1/audio/speech` accepts AIRI's `model`, `input`, and `voice` fields plus optional speech options; it always returns `audio/wav` regardless of the requested format or speed. The response is valid 24 kHz mono 16-bit PCM: 50 ms per input code point, with a minimum of 0.25 s and maximum of 30 s, holding a 180 Hz hum with one syllable per word. A word takes its code points' share of the time and voices 80% of it; whitespace is silent. A word of six or more letters, or one ending in `!`, is stressed, about three times as loud, so the speech beats the app times to stresses in the audio have stresses to find. It exercises decoding, playback timing, completion, amplitude-driven lip sync and speech beats, not voice quality.

Every HTTP request appends one JSON line to `--log` (default `.temp/qa/llm-requests.jsonl`) with `method`, `path`, the original parsed `body`, `selectedEntryIndex` (null outside a selected completion), `status`, and an ISO `timestamp`. Malformed JSON has a null body. Authorization headers are not logged. The log appends across restarts; choose a fresh path per scenario.

Run the pure replay and real xsai transport tests with:

```bash
pnpm -F @proj-airi/qa-tools exec vitest run --project node src/llm
```

## Clean-start smoke

`qa:smoke` proves that the app starts without errors. It launches the development app with a fresh `APP_USER_DATA_PATH` profile, completes onboarding, waits for the motion QA bridge, optionally imports `--model` (the same formats and `--kind` rules as `qa:app`), waits `--settle` seconds (default 20), screenshots the stage, and tears down.

```bash
pnpm qa:smoke                                              # Linux: pnpm qa:display run -- pnpm --silent qa:smoke (required; see Linux host session guard)
pnpm qa:smoke --model /models/character.zip --settle 10
pnpm qa:smoke --model /models/miku/miku.pmx --stage-host desktop   # the full-screen desktop stage instead of the classic window
pnpm qa:smoke --model /models/miku/miku.pmx --stage-host desktop --expect-host window   # a platform whose gate keeps the classic window (sway)
pnpm qa:smoke --xwayland                                   # launch through dev:xwayland inside a Wayland session
```

By default the smoke forces the classic window (`AIRI_STAGE_HOST=window`). `--stage-host desktop` instead saves the desktop stage setting and the model's renderer in the temporary profile's `stage-config.json`, so the launch goes through `selectHostMode` and its platform gate, and attaches to the `#/stage` page. It needs a `--model`.

`--expect-host` names the host the run must end in; it defaults to `--stage-host`. On a platform where the gate keeps the classic window, such as a `qa:display --compositor sway` session, pass `--stage-host desktop --expect-host window`: the run then attaches to the classic `#/` window, imports the model there, and passes only when the main process logged `Building the classic window host`, the collector attached to a `#/` window, and no `#/stage` window existed at any time during the run. Every run checks the same three facts for its expected host (`#/stage` instead of `#/` for the desktop stage), so a run that silently ended in the other host fails. `--expect-host desktop` needs `--stage-host desktop`. The summary reports `expectHost`.

`--xwayland` launches `dev:xwayland` (`--ozone-platform=x11`) instead of `dev`, and its run directory ends in `-clean-start-xwayland`. `--electron-arg=<switch>` (repeatable; write it with `=` because the value starts with `--`) appends one Chromium or Electron switch to the Electron command line through electron-vite's `--` passthrough. The X11 QA display (`qa:display --compositor x11`, Xvfb with Openbox) has no GPU, and WebGL fails there with `WebGL unsupported` or `WebGL context creation failed`, so run the smoke there with software GL:

```bash
pnpm qa:display run --name x11 -- pnpm --silent qa:smoke \
  --electron-arg=--use-gl=angle --electron-arg=--use-angle=swiftshader \
  --electron-arg=--enable-unsafe-swiftshader --electron-arg=--ignore-gpu-blocklist
```

The session itself does not add these switches; the smoke passes them only when asked, so a run on a GPU session keeps the real GL path.

While the app runs, a CDP collector attaches to every window, including windows opened later, and records uncaught exceptions, unhandled rejections, `console.error` and failed `console.assert` calls, and browser error log entries such as failed resource loads. Enabling the domains replays what V8 buffered before the attach, so errors from the first paint count. After teardown, the main-process log is scanned for app logger `[error]` lines, uncaught exceptions, and unhandled rejections. Chromium's own `:ERROR:` lines and the renderer errors that Vite echoes as `[vite] (client)` are excluded.

Any error that does not match an entry in `fixtures/smoke/allowed-errors.json` (or `--allow <json>`) fails the run, and so does a window the collector could not attach to. Each allowlist entry names its `kind` (`exception`, `console`, `log`, or `main`), a regular-expression `pattern`, a `reason`, the date it was `added`, and when to remove it (`removeWhen`). Add an entry only for a concrete, understood cause; an unexplained error is a finding.

Stdout is one JSON line: `ok`, `runDir`, `failure`, `expectHost`, the watched `windows`, counts of unexpected `errors` and `mainErrors`, `allowed`, `unwatchedWindows`, the `firstErrors`, and the `screenshot`. The run directory keeps `errors.json` (every error with its window, kind, text, and source), `diagnostics.json`, `stage.png`, and `app.log`. Exit 0 means a clean start, 1 means an unexpected error or a broken run, 2 means invalid arguments or setup, and 130 means interruption.

On 2026-11-09 a run on Linux in `qa:display` watched the stage, `#/inlay`, and beat-sync windows and found no errors. With a probe that threw an early exception, logged `console.error`, and rejected a promise in the renderer entry, it failed and reported all three in both app windows.

## Scripted app sessions

Use [`qa:smoke`](#clean-start-smoke) to check startup and [`qa:app`](#app-experience-sessions) to replay chat and check events. Use `AppSession` when the next step depends on what the app does, or when you need to drive another window, move the real pointer or record the stage.

Save this example as `packages/qa-tools/.temp/check.ts` so Node can resolve the package's own export. Run it from the repository root.

```ts
import process from 'node:process'

import { AppSession } from '@proj-airi/qa-tools/scripted-app'

const session = new AppSession(process.cwd())
try {
  await session.start()
  const turn = await session.send('Hello', { reply: 'Hi!', expect: [], timeoutMs: 60_000 })
  console.info(turn.ok, await session.evaluate('location.hash'), session.errors())
  console.info((await session.screenshot()).path)
}
finally {
  await session.stop()
}
```

```bash
pnpm qa:display run --name scripted -- node --import tsx packages/qa-tools/.temp/check.ts
pnpm qa:display down --name scripted
```

`start()` opens the classic window with a fresh profile and a local replay server. For the desktop stage, pass `{ stageHost: 'desktop', model }` with an absolute model path. Between `start()` and `stop()`, use the same package export for these operations.

- `session.stage` is the stage CDP connection. Pass it to `recordStage(session.stage, dir, seconds)` to write frames and `recording.ffconcat`.
- For other windows, use `fetchJson<DebugTarget[]>` to read `/json/list` on the loopback port `session.debugPort`. Pass the target’s `webSocketDebuggerUrl` to `CdpClient.connect` and close each connection you open.
- `session.script.append({ content, toolCalls, match })` queues a replay entry. Omit `reply` from `send` to use it.
- Read `lastSeq` from `await session.events()` before an action. Then `await session.events(lastSeq)` returns the events since that point.
- On a Linux KWin QA display, `await playKwinPointer([[0, 300, 200, 0]])` moves the real pointer. Each row holds elapsed milliseconds, absolute display x and y, and a phase (0 move, 1 press, 2 release, 3 leave).

For a comparison that must import code from neither checkout, run [`pnpm --silent qa:mcp`](#agent-mcp-server) over stdio in each checkout.

## App experience sessions

`qa:app` runs a disposable Electron experience session with the same replay script format as `qa:llm`. It starts `ReplayServer` in process on loopback port 0, and reuses the shared launch, CDP, model import, screenshot and ownership-checked teardown helpers in `src/t3/`.

```bash
# Inspect the entire plan without opening Electron or requiring this path to exist.
pnpm qa:app run --dry-run --model /models/character.zip --say hello --expect act,tts

# Use the qa:llm example script in an app session. qa:app owns its replay server.
pnpm qa:app run --model /models/character.zip \
  --script packages/qa-tools/fixtures/llm/example.json \
  --say hello --expect act,tts --timeout 60

# The same fixture can also be inspected separately with qa:llm.
pnpm qa:llm serve --script packages/qa-tools/fixtures/llm/example.json --port 0
```

`--say` repeats in order. `--script <json|jsonl>` and `--set <model-eval set id>` are mutually exclusive; neither flag selects the committed example. Set mode uses all transcript rows, as in `qa:llm` without `--run-key`. `--expect` is a comma-separated list of `act`, `expression`, `clip`, `tts`, `turn`, `mind`, or `idle` (default `turn`). `tts` is met only when the reply's speech has finished playing, so the run records the speech end. Every message also waits for a completed assistant turn before sending the next. Each message gets a fresh event sequence cursor and one `--timeout` budget in seconds (default 60, maximum 3600) covering send and event collection. Startup, bridge readiness, and model import have separate T3 bounds.

`--model` accepts a Live2D ZIP or directory, MMD ZIP or PMX/PMD, and VRM. `.vrm` infers VRM and `.pmx`/`.pmd` infer MMD; ZIPs and directories default to Live2D, so pass `--kind mmd` for an MMD ZIP or directory. Directories are zipped in the run directory. A PMX/PMD input packages its parent directory with its resources; use a directory containing one model. Model bytes remain local and the temporary archive is removed at teardown. Import uses the real display-model store and waits for the shared scene's mounted lifecycle.

The fresh `APP_USER_DATA_PATH` profile receives provider records and active chat/speech selections as rows of its client databases, under the stores' exported setting keys (`writeClientSettingsExpression` of `@proj-airi/stage-shared/client-rows`), followed by onboarding completion and a leader reload. The values are stored as they are, not as JSON text. This makes the stores read the seed during initialization instead of mutating an already synchronized snapshot. The selected display model is an IndexedDB file record created by `importModelFromInput`, selected through `useSettingsStageModel().updateStageModel()`. The seed selects OpenAI Compatible Chat Completions, `airi-replay`, speech provider `openai-compatible-audio-speech`, `airi-replay-tts`, custom voice `alloy`, enabled speech, and SSML off. The replay speech endpoint returns a WAV hum with one syllable per word (see [Chat and speech replay server](#chat-and-speech-replay-server)). Saved API keys are the placeholder `replay`; plan output redacts them.

When an open `#/chat-floating` target has a visible, editable textarea, the driver focuses it and uses CDP `Input.insertText` and Enter. Otherwise `chatSend` calls `useChatStore().send` in the stage window. Both paths reach the synced leader that owns tool execution and ACT handling. The driver never uses `chat.ingest` or a tool's `execute`, and never resends through another path after typing has started.

The dev-only event ring records parsed ACT cues, applied performer expression slot changes, the reply's speech start and end, and assistant turn start/completion with at most 500 reply characters. ACT means parsed, not successfully performed. Speech starts with the reply's first played clip and ends when its playback has drained or was interrupted, not between sentences. The turn usually completes before the speech does. Expressions require a mapping that actually occupies a performer slot; an unmapped emotion can produce ACT without expression. Clip/action start/end is currently **not wired**: the shared stage has no renderer-neutral clip lifecycle subscription, so `--expect clip` times out. VRM has no performer expression slot events. There is no synthetic success event for these gaps.

The headless MMD runner declares `MMD_NATURAL_CAPABILITIES` before the first
frame, without consuming a random draw. Mind events include a `refusals` JSON
array of cause, intent kind, and reason; they contain no stimulus content.
A refused request remains observable even when it yields no intent.

The ring also records one `mind` event for every step of the character mind (`CharacterMind.receive`). Its payload holds scalars only: `stimulus`, the kinds of the step's stimuli (`touch`, `emotion`, `expression-request`, `expression-clear`, `voice-outcome`, `presence`, `screen-change`, `idle`, `idle-wake`, `idle-play`, `cursor`; comma-separated when one step has several, as a desktop wake with a screen change does); `gesture`, the touch gesture (`poke`, `pet-start`, `pet-end`) or null; `outcome`, the result a `voice-outcome` reports (`spoken`, `declined`, `cancelled`, `failed`, `refused`) or null; `intents`, a JSON array of `{ channel, kind, id, cause }`, one object per intent, to which an `idle-act` adds `act` and `requested`, an `idle-errand` adds `errand`, and a `cursor-episode` adds `band` and `engaging`; and the voice decision of a touch that reached the voice policy: `voice` (`speak`, `hold`, or null when no decision was made), `voiceLine` (`pet-soft`, `poke-protest`, or null), and `voiceReason` (the hold reason, or null). It records no point, mood dose, situation id, or text. A touch reaches the mind only under the Natural driver; an ACT emotion reaches it under every driver, so `--expect mind` is met by a reply that carries one. Presence and screen-change stimuli reach it under every driver. A spoken touch reaction adds a second step, the `voice-outcome`, after the step of the touch. A step whose stimulus is `presence` also carries `away` (whether the user is away after the step) and `wake` (`unlock`, `resume`, or null when the user came back without a wake); other steps carry neither. A step whose stimulus is `cursor` also carries `band` (`near`, `medium`, or `far`) and `opportunity` (`appeared`, `restarted`, `moved`, `nearer`, or `reopened`); a cursor report reaches the mind only under the Natural driver. A step whose stimulus is `voice-tick` also carries `gate`, the fire or hold reason of the gate evaluation (for example `forced`, `urge`, or `floor`), or null when the gate skipped because a line or another unprompted turn was open; and `category`, the reason category of a fire (for example `open`), or null. The gate ticks every 2 s, so the ring leaves out an unforced tick that yields no intent, and likewise a step of only idle reports or idle wakes that yields none; a forced tick and a tick that fires are always recorded. A fire's `voice/speak` intent is followed by the unprompted turn's `turn` and `tts` events and by a `voice-outcome` step (`spoken` or `declined`). Every `mind` step also carries `lines`, the kinds of its `voice/speak` lines (`reaction`, `reach-out`, or `widget`), and `cues`, its body cues (`about-to-speak` before a reach-out or widget line, `let-go` when she declines one); each is comma-separated, or null when the step has none. A widget request that she speaks shows as a step with `lines` `widget` and `cues` `about-to-speak`, and its decline as a `voice-outcome` step with `cues` `let-go`.

The ring also records one `idle` event for each idle report of the Natural driver in the Live2D or MMD scene, with `phase` (`start` or `end`) and `behaviour` (for example `sleep`). Under the Universal driver no `idle` events appear.

### Fake ScreenSaver

On Linux, lock QA runs `scripts/linux/fake-screensaver.py` inside the QA display of the app session. It exports `/org/freedesktop/ScreenSaver`, owns `org.freedesktop.ScreenSaver` on the session's private bus, answers `GetActive`, emits `ActiveChanged(true)` `--lock-after` seconds after it starts and `ActiveChanged(false)` `--unlock-after` seconds after it starts, and exits 5 s later: the app drops a signal whose sender name has no owner when it arrives. It prints one JSON line per step. The app's lock source reads it because the private system bus of a QA display has no logind. It exits 2 outside a QA display or when the name already has an owner.

Run it in the display the app runs in. For an `airi-qa` MCP session, set `qa_display` to the `display` that `airi_start` returns (`mcp-` and the server's pid):

```sh
pnpm qa:display run --name "$qa_display" -- python3 -I packages/qa-tools/scripts/linux/fake-screensaver.py --lock-after 5 --unlock-after 50
```

The app takes its first `GetActive` answer as the baseline, so leave a few seconds before the lock.

`--record <seconds>` (at most 600) records the stage page through the CDP screencast after the screenshot: one JPEG per painted frame in `recording/`, and `recording/recording.ffconcat` with each frame's duration. `diagnostics.json` holds the frame count and the span as `recording`. Make a video with `ffmpeg -f concat -i recording.ffconcat -fps_mode vfr -pix_fmt yuv420p recording.mp4` inside that folder.

`--perf-dir <dir>` turns on perf recording in the launched app (`AIRI_PERF_RECORD=1`, `AIRI_PERF_DIR=<absolute dir>`). Without it every QA launch sets `AIRI_PERF_RECORD=0`, so QA sessions stay out of perf recording. `--out <dir>` must name a new directory; otherwise the existing run helper creates `.temp/qa/<timestamp>-app-experience`. `--keep-open` retains Electron and the replay server until interruption, then tears down. SIGINT/SIGTERM exit 130, including during keep-open. An interrupt during keep-open comes after every expectation was checked, so it does not turn the summary's `ok` false; an interrupt before that does. The driver forces the development window stage host unless `--stage-host desktop` asks for the full-screen desktop stage, which needs a `--model`: the session then saves the desktop stage setting and the model's renderer in the temporary profile and attaches to the `#/stage` page, as `qa:smoke --stage-host desktop` does, and fails on a platform whose gate keeps the classic window. It keeps its temporary profile separate from personal settings, and refuses another Electron session in the same worktree.

Stdout contains one compact JSON summary line (`ok`, `runDir`, `model`, `sendPath`, event counts, `missing`, `screenshot`, `diagnostics`, `durationMs`). `sendPath` is `composer`, `chatSend`, `mixed`, or null before sending. Diagnostics include bridge state, per-message cursors, missing kinds, event timestamps, replay request log, timings, and teardown receipts. A broken run exits 1 and still attempts screenshot/diagnostics and teardown. Invalid arguments or refused setup exit 2; success exits 0. Dry run prints the full JSON plan, creates no run, takes no lease, starts no server or app, and does not read model/script files.

The summary also reports `pageErrors`, the number of renderer errors the clean-start collector recorded in any window, and `diagnostics.json` lists them. They do not change `ok`; use `qa:smoke` to gate on errors.

Every `qa:app` session samples host memory every 2 seconds and appends one JSON line per sample to `memory.jsonl` in the run directory, which `run.json` lists as an artifact. Each line holds the time, the used bytes, the compressed bytes, the swap used, the pressure level, and the Linux PSI `some avg10` value; fields the platform does not report are null. On macOS, used memory is active, wired, and compressor-occupied pages, and pressure comes from `kern.memorystatus_vm_pressure_level`. On Linux, used memory is `MemTotal - MemAvailable`, pressure is null, and PSI comes from `/proc/pressure/memory` when the kernel has it. The stdout summary has a `memory` object with `peakUsedGiB`, `peakCompressedGiB`, `maxPressure`, `peakPsiSome10`, and `swapDeltaMiB` (swap at the last sample minus swap at the first). Sampling stops before teardown, so the swap figure describes the app while it is still loaded. `memory` is null when the platform is unsupported or no read succeeded. A failed read skips only its tick. Memory is reported only and never changes `ok`; `diagnostics.json` keeps the full figures, including total memory and the first read error. Host memory includes the model server, so a local model's footprint shows here too.

Live acceptance so far covers one configuration: on 2026-11-09, on Linux in `qa:display`, a ForBOOTH Live2D directory with the example script and `--say hello --expect act,tts` passed in 47 seconds through the `chatSend` path, with ACT, expression, TTS, and turn events, a rendered character in the screenshot, and a clean teardown. The owner must still verify the composer path, MMD and VRM, interruption, and Windows and macOS. Unit tests and dry run do not prove those behaviors.

```bash
pnpm -F @proj-airi/qa-tools exec vitest run --project node src/app
```

## Cost check

A cost check tells the author of a render-loop change, before the pull request exists, whether the change made a frame obviously slower. It runs on macOS and Linux. The [PR cost check ADR](../../docs/ai/adr/2026-12-04-pr-cost-check.md) records why, and the [QA and performance glossary](GLOSSARY.md) defines its terms.

```bash
pnpm perf:cost profile               # at the start of a change, before edits
pnpm perf:cost check [--base <ref>]  # after the final rebase
```

Both commands refuse uncommitted changes to tracked files and run the MMD model that `AIRI_QA_MMD_MODEL` names in the checkout's `.env.qa`. Each run is a headless `pnpm qa:motion3d run` of the cost scenarios `idle-scripted`, `speak` and `walk`, seed 1, `--seconds 15 --warmup 5`, so one run takes about 20 s.

`profile` runs each scenario once at HEAD and prints each frame step's mean time against the 16.7 ms frame budget. Profiles are cached per commit, model, machine and recipe in `airi-perf/cost/profiles/` in the per-machine state directory (the directory of `bench.jsonl`), so a second session on the same commit prints without running.

`check` compares HEAD with `git merge-base HEAD <ref>` (default `origin/main`; for a stacked pull request, `origin/<parent branch>`). It fetches `origin`, prepares the base checkout, then runs base, tip, tip, base for each scenario and compares the median frame-step means of each side. The base checkout is a detached worktree, `perf-cost-base`, in the directory `pnpm wt new` uses, locked so `pnpm wt gc` leaves it. A new base commit costs an install and a Turbo-cached `build:packages`. One check runs at a time on a machine: a second waits up to 15 minutes for `airi-perf/cost/base.lock`, and a lock whose pid is dead stops the check with the path to remove by hand. An interrupted check (Ctrl-C or SIGTERM) stops its run and releases the lock. A base checkout with changes to tracked files is refused, never reset. A run counts when it writes a summary and exits 0, or exits 1 with arm-hold collisions. Run output goes to `.temp/cost-check/<time>-<pid>/`, and `report.md` there holds the report.

The verdict is `off` when, in any scenario, the summed frame steps rise by at least 1.25x and 0.5 ms, or one frame step rises by at least 1.5x and 0.25 ms; otherwise `ok`. A frame step measured on one side only counts as 0 ms on the other. A scenario whose two sides differ in scenario version, seed, warm-up or frame count is listed as not compared; when none compares, the check exits 1. The report starts with a fixed line that `pnpm evidence status` reads:

```text
Cost check: <ok|off>, tip <sha> against base <sha> on <platform> <arch>, <CPU model> (pnpm perf:cost check)
```

Paste the whole report into the pull request body. When it says `off`, reduce the cost or add a line `Accepted cost: <reason>`. Milliseconds compare only within one machine. Exit codes: 0 for a report, `ok` or `off`; 1 when a run breaks, a checkout changes during the check, or the lock is not free in time; 2 for invalid arguments, uncommitted changes, or a missing model.

```bash
pnpm -F @proj-airi/qa-tools exec vitest run --project node src/cost
```

## Perf reports

`pnpm perf` reads the desktop app's perf recording directories and never writes into them. Without `--dir` it reads the defaults for `pnpm dev` and packaged builds: `<config>/@proj-airi/stage-tamagotchi/perf` and `<config>/ai.moeru.airi/perf` (Electron names userData after the package name, which electron-builder sets to `ai.moeru.airi` for packaged builds), where `<config>` is `$XDG_CONFIG_HOME` (default `~/.config`) on Linux, `~/Library/Application Support` on macOS, and `%APPDATA%` on Windows. `--dir <path>` repeats and replaces the defaults; use it for `qa:app --perf-dir` runs and for apps started with `APP_USER_DATA_PATH` or `AIRI_PERF_DIR`.

```bash
pnpm perf sessions [--since 7d] [--json] [--dir <path>]...
pnpm perf incident --list [--json] [--dir <path>]...
pnpm perf incident <id> [--json] [--dir <path>]...
pnpm perf features [--feature <key>] [--metric p50FrameMs|share21|share36|share100|cpuPct|workingSetKb] [--seed 1] [--json] [--dir <path>]...
pnpm perf compare <shaA> <shaB> [--include-dirty] [--json] [--dir <path>]...
pnpm perf bench [--scenario <id>] [--since 7d] [--json]
pnpm perf compare --bench <refA> <refB> [--scenario <id>] [--metric <metric>] [--json]
pnpm perf status [--json]
pnpm perf --help
```

`sessions` prints one row per session with its segments merged: start (UTC), duration, short sha (`*` when any identity epoch was dirty, `~n` when the session saw n epochs), host, renderer and model, fps, the share of frames at or above 36 ms and 100 ms, the window-weighted median stage-window CPU (percent of one core), the largest stage-window working set, incidents, and the `live`, `recovered`, and `failed:n` flags. `--since` takes `<n>m`, `<n>h`, or `<n>d` and keeps sessions that started within that window. `--json` prints an array of the same rows with `null` where no segment holds a value. `fps` is exact over the counted windows: their frames divided by the number of counted windows times 5 s. Counted windows are the stage-window rollups that the reducer includes, after settling and visibility exclusions. `medianFpsLowerBound` is 1000 divided by the median frame interval's bin upper edge, so it snaps to a few values and is a lower bound; a steady 60 fps session reads about 55.6.

A segment's row in `sessions.jsonl` wins; a raw segment without a row (a live session, or one that retention has not rolled up yet) is reduced in memory with the same `SegmentRollupReducer` that retention uses. A session is `live` while its `raw/<sessionId>.live` names a running process, and an un-rolled session counts as `recovered` when it has no `recording-stop`, no later segment, and no running recorder. Liveness checks the `.live` pid on the local machine only: for a directory copied from another host, an unrelated local process with the same pid makes a dead session read as `live` and not `recovered`. The same raw segment in several `--dir` copies counts once. Rolled-up rows carry no model name or maximum working set, so `modelName` and `maxWorkingSetKb` are `null` for sessions whose segments are all rolled up; the text table falls back to the model id. Malformed and unknown-version lines are skipped and reported per file on stderr.

`incident --list` lists `incidents/*.json` files across the directories; `incident <id>` prints one, and `--json` prints the file with its path.

`features` runs `compareFeature` from `@proj-airi/stage-shared/perf/usage` on the rolled-up segment cells, each taken over all of its buckets, for one feature (`speechMuted`, `mmdPhysics`, `naturalMotion`, `mmdRoam`, `wakeWord`, `hearing`) or for all of them without `--feature`. Strata (host, renderer, model, activity, window, stage host, devtools, refresh rate, and every other feature) are never pooled. Per stratum it prints each side's blocks, sessions and windows, the median and IQR of the block values, the unpaired difference with its 90% interval, Cliff's delta, the noise floor, and the verdict. When at least 3 sessions hold both values, it also prints the paired estimate and states whether it was decisive: it decides only from 8 sessions, and paired comparisons have low power below about 8 sessions. A side short of 5 blocks, 3 sessions or 120 windows gives `insufficient data` with the counts; a feature with no stratum holding two values prints the count of each value it holds. The 90% intervals are percentile bootstraps, which under-cover at small sample sizes. `--seed` fixes the resampling, so the same data and seed give the same output.

`compare` prints, per stratum, the median of the cell medians of every metric for two commits' usage sessions. A sha argument is a prefix of 4 to 40 hex characters and must match at most one recorded commit. Cells recorded with a dirty tree are excluded unless `--include-dirty`; cells whose identity came from build info have an unknown dirty state and are kept and counted. Usage sessions of two commits differ in more than the commit, so use the bench (`pnpm perf compare --bench`) for a controlled comparison.

Both commands are observational and label their output so. They drop host-contended cells, which the app marks from its own host samples.

Exit codes: 0 for success, including when there is no perf data or the data is insufficient; 2 for invalid arguments, an unknown incident id, or a sha prefix matching several commits; 1 when reading fails.

`bench` and `compare --bench` read the `qa:bench` history, `bench.jsonl` in the per-machine state directory (`AIRI_PERF_BENCH_DIR` names another directory that holds it). They reject `--dir` with a usage error and exit 2. `bench` lists runs grouped by scenario and code state (sha, plus `*<diff hash>` for a dirty tree) with valid/total runs and the medians of the valid runs. `compare --bench` compares two refs with the shared `compareBench` statistics: a ref is a sha of at least 4 hex digits (a clean commit in the history; an ambiguous prefix is refused), `HEAD` (the checked-out commit, clean), or `worktree` (the checked-out commit and the current diff hash, hashed like the recorder's identity, untracked file contents included). Without `--scenario` it compares every scenario either ref has; without `--metric`, every judged metric (`p95FrameMsApprox`, `fps`, `stageWindowCpuPct`, `stageWindowCpuMsPerFrame`, `stageWindowWorkingSetKb`). Each side holds the valid runs of its code state; invalid runs are listed with their reasons and left out. It prints every run value, both medians, the difference, sigma and its noise source, the practical floor, the agreement count, the verdict (`regression`, `improvement`, or `within-noise`), `lowConfidence` (fewer than 10 comparable clean history commits), and `stale` (newest runs more than 7 days apart), or the refusals with their reasons. Under a `regression` or `improvement` verdict, the text output adds a `stage attribution (informational)` block for that direction, described under [Stage attribution](#stage-attribution). `--json` prints the same as an array of scenarios, each compared scenario with an `attribution` object holding `regression` and `improvement`. Exit codes: 0 when every scenario was compared, whatever the verdict; 2 for invalid arguments, a ref without runs (`no bench runs for <ref>`), or a refused comparison; 1 when reading the history or git fails.

```bash
pnpm -F @proj-airi/qa-tools exec vitest run --project node src/perf
```

`pnpm qa:bench` runs the bench-v1 matrix on the Electron app and appends one `bench-run` record per launch to `bench.jsonl`. Run it through the display guard:

```bash
pnpm qa:display run -- pnpm qa:bench [--scenario <id>] [--runs <n>] [--out <dir>] [--repo-root <checkout>] [--not-after <ISO time>]
```

`--runs` defaults to 5 and must be at least 3. Each launch waits for a calm host, starts the window stage on a fresh profile with perf recording on, and imports the model named in `.env.qa` (`AIRI_QA_MMD_MODEL`, `AIRI_QA_RIG_FORBOOTH`). The bench runs on Linux and macOS. macOS has no headless display, so `qa:display run` runs it on your desktop under `caffeinate -di`; leave the stage window uncovered, because a run whose window was hidden is invalid with `excluded-window`. A Mac on battery or in Low Power Mode at the start or the end of the measured span records the run as invalid with `on-battery` or `low-power-mode`. Bench histories are per machine, and `compare --bench` refuses to compare runs from different hosts. `--repo-root` measures another checkout with this checkout's harness and summarizer: the bench reads that checkout's `.env.qa`, launches its app, runs its scripts, and defaults `--out` to its `.temp/qa/`. The path must hold `apps/stage-tamagotchi/package.json`. `--not-after` takes an ISO time with an offset, such as `2026-11-21T06:00:00Z`; no launch starts after it, and the records already appended stay. Each launch writes its run directory `<out>/<scenario>-<n>`, and the bench refuses to start when one of them already exists, so an earlier bench's perf records never mix in. Each launch opens its run through `AppSessionCore.open`, so it also refuses a worktree that runs an Electron session, and keeps its profile in `.temp/qa-profiles`. Exit codes: 0 every run is valid, 1 a run broke or is invalid, 2 invalid arguments, refused setup, or a worktree that runs an Electron session, 3 no calm host or no mounted model in time, 4 `--not-after` was reached before a launch, 130 interrupted. Bench one commit, bench the other, then compare the two with `pnpm perf compare --bench`. Start a bench only when no other CPU-sensitive check is running: a launch waits for the host to calm down, and a run sampled on a contended host is invalid.

In an idle scenario (`mmd-idle`, `live2d-idle`), each launch also reports which idle acts the performer played during the measured span (`src/bench/acts.ts`). It reads the bridge's `state` (unchecked, because a benched commit's contract can differ) and its whole event ring once just before the span starts and once after the last rollup, after the span ends, so no bridge call falls inside the timed section. It forces no act and changes no attention or setting, and the `bench-run` record and its metrics are unchanged. The launch log prints one `acts` line, `summary.json` holds the reading under `probe.acts`, and `events.json` in the run directory keeps both raw reads and both state answers; a failed write is logged and never costs the launch its record. A reading has one of three coverages. `observed` means every event up to the second read was read; `acts: []` then means that no act ran, which is a valid result. `incomplete` means that the 512-event ring evicted events, and `gaps` says which part of the span that leaves uncertain; a boundary that may have been lost is then `null` rather than assumed, and act seconds, quiet stretches and each act's measured seconds are `null`. `missing` means that a read failed, for example on a commit whose bridge cannot answer, or that the ring changed between the reads because the stage page reloaded; nothing is then known about the span. Each act carries its behaviour, its order (`autonomous`, `requested`, or `unordered`, matched as `qa:take` matches them), its start and end in seconds from the span start, and whether it was already running at the start or still running at the end. `quiet` lists the stretches with no act running. The performance mode and the away flag are read only at the two reads, so a mode change inside the span shows only as different values at the start and the end. The bench reads the real desktop's input idle time: a person at the machine moves her toward watching. Bench-v1 starts a dev build without `APP_DEBUG=0`, so the stage opens its detached DevTools window on both sides of a comparison; that adds frame cost to both sides equally and is part of the bench-v1 setup.

To compare two commits on fresh runs only, give the bench its own history directory: `compare --bench` pools every valid run of a commit in the history it reads, including runs from earlier benches of the same commit. Run both sides with the same `AIRI_PERF_BENCH_DIR` and compare with that variable set:

```bash
AIRI_PERF_BENCH_DIR=<new dir> pnpm qa:display run -- pnpm qa:bench --scenario live2d-idle --runs 3 --repo-root <reference checkout> --out <dir>/ref
AIRI_PERF_BENCH_DIR=<new dir> pnpm qa:display run -- pnpm qa:bench --scenario live2d-idle --runs 3 --repo-root <candidate checkout> --out <dir>/cand
AIRI_PERF_BENCH_DIR=<new dir> pnpm perf compare --bench <reference sha> <candidate sha> --scenario live2d-idle
```

The perf recorder's overhead was measured once with an independent instrument; the [usage performance recording ADR](../../docs/ai/adr/2026-11-14-usage-performance-recording.md) records the result. Frame-time comparisons between commits use `pnpm qa:bench`. `measure` has no `--help` flag: an unknown option prints its usage and exits 2.

A manual `qa:bench` run still puts its per-run scratch directory in the system temporary directory (`os.tmpdir()`). The perf tracker sets `TMPDIR` to its state directory for the benches it starts. The [perf regression loop ADR](../../docs/ai/adr/2026-11-21-perf-regression-loop.md) records the design of the stage attribution, `pnpm perf status`, and the tracker below.

### Stage attribution

A `bench-run` record carries `stages` when the renderer timed its frame stages. The field maps each stage id to `msPerFrame`, `p95MsApprox`, and `n`. `msPerFrame` is the stage's total time divided by the run's frame count, so the stages of a run add up to `metrics.stageSumMeanMs`. `p95MsApprox` is the approximate 95th-percentile duration of one call, and `n` is the call count. A record without `stages` did not record them. This includes records written before per-stage recording, and readers treat them as "not recorded" by permanent policy.

Stage attribution is information, not a verdict. No stage passes or fails. `compare --bench` prints attribution only under a metric's `regression` or `improvement` verdict, and only for that direction:

- `stage <id>  +0.42 ms/frame  (z 3.1)` lists up to 5 stages that moved in the verdict's direction. Under a regression, a stage qualifies when its shift is above +0.02 ms per frame and its z is above 1. Under an improvement, its shift must be below -0.02 ms per frame and its z below -1. The shift and the z are signed, B minus A. The z is the shift over the stage's MAD sigma, which is pooled with the same trailing clean history commits as the metric once at least 3 history runs carry the stage. A stage whose sigma is 0 qualifies on its shift alone, which must still exceed 0.02 ms per frame in the verdict's direction. It prints `(no measured noise)` in place of the z and ranks ahead of every stage with a z, largest absolute shift first. In `--json` such a stage has `z: null` and `zeroNoise: true`.
- `no timed stage moved` means that the cost lies outside the timed stages, such as GPU, compositor, or untimed work.
- `stage timings not recorded for this scenario` means that A or B has no run with `stages`.

### Perf status

`pnpm perf status` reads the bench history, the tracker log `track.jsonl` beside it, the accepted costs of the checkout it runs in, and `origin/main`. Like the rest of `pnpm perf`, it never writes. Qualifier lines come first:

- `stale` when no tracker tick started in the last 48 h;
- `lowConfidence` when the bench history holds fewer than 10 distinct clean commits;
- `main tip not benched` when `origin/main` has no clean run;
- a `gh` failure streak, because open PRs are not benched while `gh` fails.

After the qualifiers come these sections:

- the open findings, each with its scenario, metric, difference, practical floor, PR, and top stage;
- the last tick, with its age and exit code (`running` before its `tick-end`);
- the main tip;
- the outcome mix (`fixed`, `accepted`, `noise`, and the noise share);
- findings closed in the last 14 days;
- the accepted costs, each with the commit that introduced it, or `uncommitted`;
- baseline resets in the last 14 days;
- per scenario, the median `msPerFrame` of each stage at the latest benched main tip.

`--json` prints the same fields: `lastTick`, `trackerStale`, `mainTip`, `lowConfidence`, `open`, `recentlyClosed`, `outcomes` with `noiseShare`, `accepted`, `baselineResets`, `ghFailureStreak`, and `stages`. Status reads accepted costs from its own checkout. To see an entry on a branch, run status in that branch's worktree. Exit codes follow `pnpm perf`: 0, including an empty history; 2 for invalid arguments; 1 when reading fails.

### Perf tracker

`pnpm perf:track` is the only perf command that writes. It records the tracker's work in `track.jsonl`, the file beside `bench.jsonl` in the per-machine state directory (`AIRI_PERF_BENCH_DIR` moves both). A new file is readable by its owner only.

```bash
pnpm perf:track tick [--subject <ref> --baseline <ref>] [--scenario <id>] [--runs <n>] [--deadline HH:MM] [--plan-only] [--trigger timer|manual]
pnpm perf:track close <id> --resolution fixed|accepted|noise [--at <sha>] [--note <text>]
pnpm perf:track install-timer [--ref <ref>]
pnpm perf:track uninstall-timer
pnpm perf:track --help
```

Exit codes:

- 0 success, including a tick whose subjects were skipped, deferred, or broken;
- 1 an unexpected step broke, the app worktree could not be prepared, or reading failed;
- 2 a usage error or an id that is not an open finding;
- 130 interrupted.

#### Events

Each line of `track.jsonl` is one event with `v` (1), `t` (epoch milliseconds), and `event`. Readers skip malformed lines and lines of another `v`, and count them on stderr. The events are:

- `tick-start`, with `tickId` and `trigger`.
- `discovery`, with `mainTip` and the open PRs (number, head, merge-base baseline, base ref). `prs` is `null` and `ghError` holds the message when `gh` failed.
- `subject`, with one subject (`main`, `pr` with its number, or `manual`), its baseline, its scenarios, and an outcome: `benched`, `already-benched`, `deferred`, `skipped`, or `broken`. A `reason` says why a subject was not benched, for example `deadline`, `capacity`, `plan-only`, `host-busy`, `outside-window`, `subject-dirty`, `subject-unsupported`, `sha-mismatch`, `no-records`, or `bench-exit-<code>`.
- `baseline-reset`, of kind `environment` or `not-comparable` (see [Comparisons](#comparisons)).
- `finding-open`, `observed-again`, and `finding-close` (see [Findings](#findings)).
- `batch-commented`, with a batch's base and tip and its render-loop PRs, once every comment of that batch was written (see [Batch comments](#batch-comments)).
- `tick-end`, with the exit code and the duration.

#### Subjects and baselines

A tick plans its subjects and their baselines:

- The `origin/main` tip is benched with 5 runs per side. It is compared with the previous benched main tip and with an anchor, a main tip benched 3 to 6 days earlier, when one exists.
- An open PR head is a subject only when its diff touches a render-loop path. The paths and the scenarios each one maps to are `renderLoopPaths` in `src/track/paths.ts`, and test files count for none. The head is benched with 3 runs, only in the mapped scenarios. It is compared with `git merge-base <head> origin/<base branch>`, so a stacked or unrebased PR is measured against its own starting point, not against `main`.
- PRs that were benched least recently come first.
- A side that already has enough clean runs in the current environment is not benched again. A subject with no missing side is `already-benched`.

`--subject` and `--baseline` together bench one manual pair, in every scenario unless `--scenario` names one. `--runs` sets that pair's runs, at least 3 (default 5). The finding's `reproduce` command uses this mode. `--plan-only`, or `AIRI_PERF_TRACK_PLAN_ONLY=1`, records the plan without benching.

Each subject's cost is estimated from its missing bench sides. The estimate also reserves time for a four-pass confirmation of every baseline and scenario pair. When the cost does not fit the time left before the deadline, the subject is `deferred` with reason `capacity` and waits for a later night.

#### Comparisons

Runs are compared only within one environment: the host and the model fingerprint of the newest run of each scenario.

- A side benched only under an older environment gets a `baseline-reset` of kind `environment` and is benched again.
- Sides whose Electron version, build mode, or scenario version differ get one `baseline-reset` of kind `not-comparable` per subject, baseline, and scenario. The comparison is never retried.
- A side with too few runs is benched once more.
- A `stale` comparison, whose sides are more than 7 days apart, opens nothing.

A `regression` verdict is only a candidate. The confirm step benches it again in reverse order: baseline, subject, subject, baseline, with 3 runs each. It judges only the runs of that window, so cached runs cannot confirm a candidate. A candidate that is no longer a regression opens nothing.

#### Findings

A confirmed regression appends `finding-open`. The finding holds:

- the id `<scenario>:<metric>:<baseline sha7>..<subject sha7>`;
- the subject and baseline, with the PR number for a PR subject;
- both medians, the difference, the practical floor, sigma, and `lowConfidence`;
- up to 5 `topStages`, or `noStageMoved`;
- the number of commits in the range, and the range commits that touch render-loop paths;
- `reproduce`, a `pnpm perf:track tick --baseline <sha> --subject <sha> --scenario <id>` command;
- `closeCheck`, the `pnpm perf compare --bench <baseline> <fix sha> --scenario <id> --metric <metric>` command that must show `within-noise` or `improvement`.

When a confirmed regression matches an open finding with the same scenario and metric, and their commit ranges overlap by sha or by patch identity, the tracker appends `observed-again` instead of a second finding. This covers the anchor flagging a known regression again, and a PR finding seen on `main` after a rebase merge.

Every finding ends as `fixed`, `accepted`, or `noise`:

- `pnpm perf:track close <id> --resolution <resolution> [--at <sha>] [--note <text>]` closes it by hand. It refuses an id that is not open, lists the open ids, and exits 2.
- The tracker closes a finding as `fixed` when a later subject of the same line (`main`, or the same PR), compared with the finding's baseline, is `within-noise` or an `improvement`.
- The tracker closes a finding as `accepted` when an accepted cost covers it.

The outcome mix in `pnpm perf status`, the noise share above all, shows whether the floors and the sigma factor can be trusted.

#### Accepted costs

An intended cost is an entry in the committed `packages/qa-tools/perf/accepted-costs.json`:

```json
{ "entries": [{ "id": "mmd-hair-physics", "scenario": "mmd-idle", "metric": "stageWindowCpuMsPerFrame", "reason": "Hair physics is a feature.", "accepted": "2026-11-21" }] }
```

An `id` is kebab-case and unique. `scenario` is a bench-v1 scenario, `metric` a judged bench metric, `reason` must not be empty, and `accepted` is a `YYYY-MM-DD` date. An entry holds no sha, no measured value, and no host value. Commit the entry with the change that pays the cost, or later.

For each subject, the tracker reads the entries from the subject's own tree and resolves each entry in the subject's own history. Neither the tool checkout nor `origin/main` decides which entries apply. To resolve an entry, the tracker parses each committed version of the file reachable from the subject and takes the first commit, in history order, whose version holds the id. This survives reformatting the file, an entry in the same commit as the change, and a rebase merge that gives that commit a new sha. An entry accepts a finding with the same scenario and metric in these cases:

- its commit lies in the finding's range;
- its commit comes after the subject (late acceptance: the tracker flagged first, and the entry was committed later);
- every commit of the range has a patch-equivalent in the history of the entry's commit, as after a rebase merge.

The tracker then appends `finding-close` with `resolution: 'accepted'`, `by: 'tracker'`, and `at` set to the entry's commit, and benches that commit as the new baseline. When an entry's commit lies in the subject's history but not in the regular baseline's history, the entry's metric is compared with that commit, a baseline of kind `accepted`, and the scenario's other metrics keep the regular baseline. A cost accepted in the same commit as the change therefore opens no finding on that metric.

#### Ticks

A tick runs from the tool checkout: the `perf-track-runner` worktree under the timer, or the current worktree when run by hand. It never runs in the main checkout, and it never runs inside `qa:display`.

1. The tick takes the lock `track.lock` in the state directory, which holds its pid. When a live process holds the lock, the tick prints `already running`, appends nothing, and exits 0. A lock whose pid is dead is stale and is removed.
2. The tick appends `tick-start`. Its `tickId` is the local start time, `yyyyMMdd-HHmmss`. Times of day are read with `date-fns` in the system time zone.
3. With `--trigger timer`, a tick that starts outside 01:00 to 06:30 local time records a `skipped` subject with reason `outside-window` and exits 0. This stops a missed run that `Persistent=true` starts at a daytime wake.
4. Unless `--plan-only` is set, the tick samples the host. On a contended host it records a `skipped` subject with reason `host-busy: <load>` and exits 0. The host check sees CPU load only, not GPU load.
5. The tick fetches `origin` in the main checkout, which it only fetches and reads. Unless it benches a manual pair, it lists the open PRs with `gh`, fetches each PR head, and computes its merge base and changed paths. When `gh` fails, `discovery` records `ghError`, and the tick plans the main tip only.
6. The tick plans the subjects. With `--plan-only`, it records each planned subject as `skipped` with reason `plan-only`, or as `deferred` with reason `capacity`, and benches nothing.
7. The tick benches each subject's missing sides in the app worktree `perf-track`, which it creates and locks on first use. To prepare a side, it does the following:
   1. It checks out the sha.
   2. It runs `git clean -fdxq`, which keeps `.env.qa`, `node_modules`, and the downloaded Cubism SDK directory.
   3. It runs `pnpm install --frozen-lockfile`.
   4. It runs `pnpm run build:packages`, because the clean removed the package builds and an install that finds `node_modules` current skips the postinstall that builds them.
   5. It checks that tracked files are unchanged.
   6. It writes the model paths from the main checkout's `.env.qa` into the worktree's `.env.qa`, unchanged, so the model fingerprint matches the history.
   7. It runs `pnpm qa:setup cubism` when Cubism Core is missing.

   A prepared sha is reused within the tick, except by the confirmation passes. A failed install, build, or setup fails the tick with exit 1.
8. The tick runs each bench as `pnpm qa:display run --name perf-track -- pnpm qa:bench --repo-root <app worktree> --scenario <id> --runs <n> --out <dir>`, from the tool checkout. Each invocation gets a fresh `--out` directory, `runs/<tickId>/<seq>-<sha7>-<scenario>` in the state directory, and the confirmation passes and rebenches are included. After every bench, a failed one included, the tick runs `pnpm qa:display down --name perf-track`.
9. The tick judges each subject against each baseline. When a side has too few runs, it benches both sides once more. It confirms candidates, then appends the subject's outcome, its baseline resets, and each `observed-again` or `finding-open`. After all subjects, it keeps one comment on each open PR it has comparable runs for (see [PR comments](#pr-comments)), and, unless it benches a manual pair, one comment on each render-loop PR of every batch that is not done yet (see [Batch comments](#batch-comments)). Then it appends the `accepted` and `fixed` closes and benches the new accepted baselines that still fit.
10. When at least one finding opened, the tick sends one desktop notification with `notify-send --app-name=AIRI`. `AIRI_PERF_TRACK_NOTIFY=0` turns it off, together with the PR and batch comments, and every QA run sets it. A failed notification is logged and does not change the exit code.
11. The tick appends `tick-end` with its exit code. It then removes the lock, empties its scratch directory, and keeps the run directories of the last 7 ticks.

Stdout holds only the tick's own lines: one line per subject with its outcome, a line for each finding that opened, was observed again, or closed, a line for each PR or batch comment posted or updated, and `tick <tickId> exited <code>`. The output of the benches and the other children goes to stderr.

A tick that is not a manual pair has a deadline: the next `--deadline` time after the tick started, 06:30 local time by default. A manual pair has no deadline unless `--deadline` is given. Before each bench, the confirmation passes included, the tick checks the clock. Once the deadline has passed, it starts no further bench, and the remaining subjects are `deferred` with reason `deadline`. The bench gets the deadline as `--not-after`. Its exit codes map to subject outcomes:

- 0 records nothing yet: the tick checks the new records first. No new record gives `broken` with reason `no-records`. A record of another sha gives `sha-mismatch`, and a dirty record gives `subject-dirty`.
- 1 is how `qa:bench` reports an invalid run (`host-contended` or `excluded-window`), so the tick checks the new records first. When the bench recorded at least one invalid run, every new record is of the sha and clean, and every invalid one carries an `invalidReason`, the valid runs count. When they are fewer than the step asked for, the tick benches that side once more with the same arguments; past the deadline it starts no retry, and the subject is `deferred` with reason `deadline`. In the initial comparison, the tick then judges on the eligible runs, and a side still short, including one with no valid run at all, gets the rebench of both sides that any side with too few runs gets, once per subject. Exit 1 with no new record, a record of another sha, a dirty record, or an invalid run without an `invalidReason` records `broken` with reason `bench-exit-1`. The retry, its deadline check, and these `broken` cases apply to the confirmation passes too, but a confirmation gets no rebench of both sides: when its fresh valid runs are too few to compare, the candidate is not confirmed, so it opens no finding and appends no `observed-again`, and the subject keeps its `benched` or `already-benched` outcome.
- 4 records `deferred` with reason `deadline`, and the tick starts no further bench.
- 3 records `deferred` with reason `host-busy`, and the tick starts no further bench.
- 2 records `skipped` with reason `subject-unsupported`, and the tick continues.
- 130 stops the tick, which exits 130.
- Any other code records `broken` with reason `bench-exit-<code>`, and the tick continues.

Tracked files that still differ after the clean give `broken` with reason `subject-dirty`. The tick's `pnpm` children run with `TMPDIR` set to the state directory's `tmp/`, so bench scratch stays out of the system temporary directory. These children are the install, `build:packages`, `qa:setup cubism`, `qa:display`, and `qa:bench`. `git`, `gh`, and `notify-send` run with the caller's environment, including its `TMPDIR`.

The tick exits 0 when it finished, even when subjects were skipped, deferred, or broken. A bench that exits 1 without only invalid runs makes its subject `broken`, and the tick goes on. The tick exits 1 only when an unexpected step broke, for example when the app worktree could not be prepared. It exits 130 when interrupted, and 2 for an unknown `--scenario`, before anything is written.

#### PR comments

The tick keeps one comment on each open PR it benched, so a reviewer reads the PR's cost without running a bench. The comment starts with `<!-- airi-perf-track -->`. It compares the PR head with its merge base on the metrics the tracker judges, as a table of base and tip medians, differences, practical floors, and verdicts. `lowConfidence` and `stale` stay next to the verdict they qualify, a refused scenario shows its reasons, and a regression or improvement is followed by its stage attribution. A later tick edits the tracker's newest comment on that PR when the text changed, and leaves it alone otherwise. A `gh` failure is logged and does not change the tick's exit code.

#### Batch comments

Pull requests merge minutes after they open, so the tracker rarely benches one while it is open. It leaves a clue on each one after the merge instead. A batch is the commits that landed on `main` between two consecutive benched main tips; a deferred or broken night adds no tip, so its commits join the next batch. After each tick that is not a manual pair, the tracker comments every batch of the benched main tips in `track.jsonl` that is not done yet, oldest first, on every render-loop PR that landed in it, including when nothing moved. Once all of a batch's comments were written, the tick appends `batch-commented` and later ticks skip that batch; a batch whose listing or comment failed is tried again by the next tick. The tick lists the PRs merged into `main` from a day before the batch's base to a day after its tip with `gh`, and refuses the batch when the list fills its page of 500. It finds each PR's landing, the last of its rebased commits on `main`, among the batch's first-parent commits; the PR's commit count gives the commit before its first one. A PR counts as render-loop when its landed diff touches a [render-loop path](#subjects-and-baselines), test files aside; renames count as a deletion and an addition, so a move out of a render-loop path counts too.

The comment starts with `<!-- airi-perf-batch -->`, so it never replaces the open-PR comment. It names the batch, lists its render-loop PRs in landing order, and compares the two main tips in the scenarios the PR touches, in the same table as the PR comment, on the runs of the tip's environment. It lists the batch's other first-parent commits whose change touches a render-loop path, such as an upstream sync merge read against its first parent or a commit made straight on `main`, because they are suspects too. It quotes the last `Cost check:` line of the PR body, from [`pnpm perf:cost check`](#cost-check), or says the body has none. When the batch got slower (a regression verdict or a finding) and every render-loop change in it is a PR whose cost check said `ok`, each comment adds that the cost is likely outside the headless MMD frame steps: GPU, Live2D, CPU or memory. It names the findings opened or observed again on exactly that batch, and says when a regression verdict in its table has no finding because the tracker's confirmation runs did not confirm it, and gives the command that benches the PR alone (`pnpm perf:track tick --subject <landing> --baseline <before>`). A later tick edits the comment when the text changed and leaves it alone otherwise. A `gh` failure is logged and does not change the tick's exit code.

#### Nightly timer

The tracker uses two persistent detached worktrees beside the checkout, under the directory that `pnpm wt new` uses:

- `perf-track-runner` holds the tracker code at the timer's ref, so the current harness benches every subject, including subjects older than the tracker.
- `perf-track` holds the subject being benched.

Both are locked with reason `perf tracker`, so `pnpm wt gc` leaves them in place.

After the tracker lands, the owner of the machine installs the timer once, by hand:

```bash
pnpm perf:track install-timer [--ref origin/main]
```

`install-timer` does the following:

1. It creates and locks the runner worktree at `--ref` (default `origin/main`) when the worktree is missing.
2. It resolves `git` and `pnpm` on `PATH` without a shell.
3. It renders `airi-perf-track.service` and `airi-perf-track.timer` from the templates in `packages/qa-tools/perf/systemd/` into `$XDG_CONFIG_HOME/systemd/user` (default `~/.config/systemd/user`), with mode 0644.
4. It reloads systemd, enables the timer, and prints the next run.

The timer fires daily at 01:00 with up to 10 minutes of random delay, and `Persistent=true` catches up a missed night. The service has these parts:

- Before each tick, it fetches and checks out the ref in the runner and runs `pnpm install --frozen-lockfile` there.
- It runs `pnpm perf:track tick --trigger timer` under `systemd-inhibit --what=sleep:idle`, so the machine stays awake while the tick runs.
- It stops after 6 hours.
- It always runs `pnpm qa:display down --name perf-track` when it stops.

The rendered units hold local paths and stay on the machine.

`pnpm perf:track uninstall-timer` disables the timer, removes both units, and reloads systemd. It leaves both worktrees in place and prints the `git worktree unlock` and `git worktree remove` commands that remove them.

```bash
pnpm -F @proj-airi/qa-tools exec vitest run --project node src/track
```

#### Nightly full test suite

This is a one-month trial, to be judged on 2027-01-22. After each perf job, `airi-nightly-tests.service` runs `pnpm test:run` and `pnpm test:root` in the `perf-track-runner` worktree, on the commit that the perf job checked out there. After the perf timer is installed, install it once, by hand:

```bash
pnpm test:nightly install
```

`install` writes the unit beside the perf units, with the runner and the `PATH` of `airi-perf-track.service`, and enables it as a want of that service. The perf units do not change. Run `install` again after you reinstall the perf timer.

To end the trial, run `pnpm test:nightly uninstall`. It disables and removes the unit, and keeps the record and the logs. Uninstall it before you delete its code from `main`, because the unit runs the code in the runner.

The unit has no timer. Starting the perf job queues it, and systemd holds it until the perf job has ended, `ExecStopPost` included. It stops after 2 hours. Each night has one result:

| Result | When | Notification |
| --- | --- | --- |
| `passed` | Both commands passed. | None |
| `skipped` | The commit already has a `passed` or `failed` result. | None |
| `failed` | A test or a package build failed. | `Nightly tests failed`, with the failed packages, the commit, and the log path |
| `could-not-run` | The perf job failed before its tick, so the runner may hold an old commit or a broken install; the runner has changes; a command ended without a test result; or the run was stopped. The next night tries the commit again. | `Nightly tests could not run`, with the `journalctl` command that shows why |

A perf job whose tick failed leaves the runner ready, so the suite runs. When the script itself cannot start, only the notification and the journal say so.

The record is `runs.tsv` in `$XDG_STATE_HOME/airi-nightly-tests` (default `~/.local/state/airi-nightly-tests`), beside one log per run. It has one row per run: start time, commit, result, minutes, and the failed packages or the reason. `AIRI_NIGHTLY_TESTS_DIR` moves both. To read it:

```bash
column -t -s $'\t' ~/.local/state/airi-nightly-tests/runs.tsv
```

After the suite, the run removes the untracked files and the edits that the tests left in the runner, so the next perf job can check out its commit. Ignored files, such as package builds and Vite caches, stay. To start a run by hand, use `systemctl --user start airi-nightly-tests.service`.

## Matched secondary bench

`pnpm qa:bench-matched` compares the app frame cost of two builds on the secondary solver, per rig and per activity. Use it for the secondary motion milestone (#331): a reference build and a candidate build, both on the solver. Use `pnpm qa:bench` and `pnpm perf compare --bench` for the app's own backend and for commit history.

```bash
pnpm qa:display run --name <name> -- pnpm qa:bench-matched --reference <checkout> --candidate <checkout> \
  --list rigs.tsv [--rig <label>]... [--scenario mmd-idle|mmd-talk|mmd-walk]... [--require <commit>]... [--out <dir>]
```

The app ships Bullet until the cutover in #320, so both builds need the QA backend flag of `stage-ui-mmd` (`setDebugFlag` with `physicsBackend`, honoured in development builds only). A reference without it gets the same wiring by cherry-pick: for the milestone's reference, create a worktree at `d1483838d`, which contains the plate fix `f64878687`, and cherry-pick the commit that adds the flag. Record its sha and tree; `matched.json` names both for each side. Both checkouts must be clean, including untracked files, and contain each `--require` commit. The bench stops if the app recorder sees a dirty checkout or a different commit during a launch.

`--list` is the list format of [Arm clearance](#arm-clearance), one model path and label per line. The bench zips the model's folder, so it refuses a folder with more than one PMX; list a copy of the folder that holds only the main model, as for Ellen's weapon.

Per rig and scenario, each launch is a `qa:bench` launch of one side's checkout with this checkout's harness: a fresh profile, the window stage (the desktop stage for `mmd-walk`, the only host with a world to walk in), the model import, the settle, the measured span, and teardown. Before the import it requests the secondary solver; at both ends of the span it reads the installed backend from the stage's diagnostics snapshot and requires `secondary` with a growing update count, or the launch is broken. The stage's frame measurement covers the same span. The scenarios are bench-v1's `mmd-idle` (120 s) and `mmd-talk` (three replayed turns), and `mmd-walk`, which walks her for 120 s between goals three leg lengths either side of where she starts, asking for the next goal each time she stands. `mmd-walk` is not part of bench-v1, so the nightly tracker does not run it.

The sides alternate reference, candidate, candidate, reference, until each has 3 valid runs. A launch that is invalid under the bench rules (host contended, an excluded window, a power limit) or broken (a failed check, a hung mount, a session that cannot open, an unreadable recording) is left out and replaced by another launch of that side; a host that stays busy, a busy worktree or processes left behind stop the bench; a group gives up after 12 launches, and its case is incomparable. Each launch waits for a calm host like `qa:bench`, so run it when no other heavy check is running.

The bench judges `fps` and the stage’s exact `p95IntervalMs` with the rules of `compareBench`. The difference must exceed 2 sigma of the pair-local noise and the practical floor (1 fps, 0.5 ms), with all 3 candidate runs on its side of the reference median. A regression in the first group runs a fresh group; when the second does not agree, a third runs. Two regression verdicts on the same metric fail the case (`confirmed-regression`), even when the other metric prompted the recheck. Two compared groups without one clear it (`unconfirmed-regression`), and the case passes; missing confirmation data leaves it `incomparable`. A group whose valid runs saw different displays (size, scale or refresh rate) or recorded none cannot be compared. A case whose first group cannot be compared is `incomparable` and fails, as does a bench that stopped before a case finished.

If a valid run lacks exact intervals, the group cannot be compared on p95. The report also prints, per side, the median histogram estimate (`p95FrameMsApprox`), the median count and share of frames over 16.67 ms, and the worst stall, from the stage's frame measurement. They are readings and do not gate. A 60 fps miss alone does not fail a case. At 60 Hz the share over 16.67 ms includes vsync jitter of a fraction of a millisecond, so read it next to the p95 and the worst stall.

Each run goes to `<out>/<rig>/<scenario>/group-<n>/<side>/<scenario>-<run>` with its perf records and `summary.json`, which holds the record and the stage readings (`probe`: backend and update counts, intervals, walk goals, and the measured windows' displays). Records go to `<out>/bench.jsonl`, never to the machine's bench history. `matched.json` (`qa-bench-matched` v1) and `matched.md` hold labels, hashes and numbers, including the host's CPU, memory and GPU labels and the display size, scale and refresh rate, with no model or checkout path; they are rewritten after every launch, so an interrupted bench keeps its record. Exit codes: 0 every case passed, 1 a confirmed regression, an incomparable or undecided case, or a stopped bench, 2 invalid arguments or refused setup, 130 interrupted.

```bash
pnpm -F @proj-airi/qa-tools exec vitest run --project node src/bench/matched.test.ts
```

## Agent MCP server

`pnpm qa:mcp` serves the `airi-qa` MCP server over stdio. It drives one disposable app session with the same launch, seed, onboarding, import, send, screenshot, and teardown helpers as `qa:app`, and the error collector of `qa:smoke`. No client has it by default. To use it, register the command `pnpm --silent qa:mcp` with the repository as its working directory: `claude mcp add airi-qa -- pnpm --silent --dir <repo> qa:mcp` for Claude Code, or `codex mcp add airi-qa -- pnpm --silent --dir <repo> qa:mcp` for Codex. If the client reports only `Connection closed`, the installed dependencies may be out of date: run `pnpm install`, then reconnect the server.

| Tool | Does |
| --- | --- |
| `airi_start` | Launches the development app with a fresh temporary profile, the in-process replay LLM and speech server, and onboarding complete, then waits for the bridge. Optional `model` (and `kind`) imports and selects a model; optional `script` loads a `qa:llm` replay script. Optional `stageHost` is `window` (default, the classic window) or `desktop`, the full-screen desktop stage: it needs a `model`, saves the desktop stage setting and the model's renderer in the temporary profile as `qa:smoke --stage-host desktop` does, and attaches every later tool to the `#/stage` window. |
| `airi_send` | Sends a chat message through the real chat path and waits for a completed turn plus the `expect` kinds. `reply` queues the assistant reply for this turn; without a script, every send needs one. |
| `airi_state`, `airi_events` | Read the bridge state and the event log, including the `mind` events described under [App experience sessions](#app-experience-sessions). |
| `airi_evaluate_voice` | Runs devtools "Evaluate now" in the leader window through the bridge verb `voiceEvaluate`: one gate tick that skips the timing guards only. It takes no input and returns `{ status: 'evaluated', decision, memory }` (the gate decision and memory as plain JSON; `decision.fire` and `decision.reason` say whether she reaches out and why) or `{ status: 'skipped', reason }` with `unprompted-pending`, `gate-not-running`, or `no-mind`. A fire starts a real unprompted turn. A hard hold, such as `dont-disturb`, still holds. |
| `airi_widget_reaction` | Posts a widget reaction request on the `airi-spark-notify-bridge` BroadcastChannel from a fresh channel object in the stage window, as a widget window does, and waits for the `response` addressed to it. Input: `headline`, optional `note`, and optional `timeoutSeconds` (default 45). The request is `{ type: 'request', requestId, fromInstanceId, payload: { headline, note?, fallbackResponseText: '' } }`; only the leader serves it, and the mind holds it until she and the user are quiet. Returns `{ text, fallback, elapsedMs }`: `text` is the spoken reaction, or null with `fallback: true` when she declined, no mind was connected, or the turn missed its deadline. Returns `{ timedOut: true, elapsedMs }` when no response came. |
| `airi_import_model` | Imports and selects another model. |
| `airi_screenshot` | Returns the stage window as an image and saves it in the run directory. |
| `airi_errors` | Lists renderer errors from every window and main-process error lines since `airi_start`. |
| `airi_eval` | Evaluates an expression in the stage window, for example to dispatch pointer events on the character and then read the `mind` events they caused. |
| `airi_stop` | Tears the session down and returns the teardown report. |

`fixtures/llm/voice.json` is the replay script for unprompted turns. Its third and fourth entries match the unprompted trigger message (`(A quiet moment. ...`, `base.prompt.unprompted-trigger`): the first speaks one short line, the second answers `<|SILENT|>`. The remaining entries match any request and answer `<|SILENT|>`, so a late unprompted turn or another request does not end in `replay_exhausted` and never takes the quiet-moment or widget entries. To get a spoken turn and then a declined one, start with `script` set to this file, call `airi_evaluate_voice` until `decision.fire` is true, and wait for the `voice-outcome` `spoken` step; then call `airi_evaluate_voice` again. Forcing skips the floor that the first line started, so the second fire takes the `<|SILENT|>` entry and ends in `voice-outcome` `declined` with no `tts`. A gate fire on its own between the two calls takes an entry too; read the `mind` events to see which turn took which.

The same file also answers widget turns. Its first two entries match the QA headline `QA widget ping`, which a widget turn's trigger message carries as its topic: the first speaks, the second answers `<|SILENT|>`. The quiet-moment entries exclude that headline, so a widget turn never takes them. To get a spoken widget line and then a declined one, call `airi_widget_reaction` with headline `QA widget ping` and read a non-null `text`, then call it again and read `fallback: true`; the `mind` events show `lines` `widget` for both requests and a `voice-outcome` `declined` with `cues` `let-go` for the second.

On Linux outside a QA display, `airi_start` starts the server's own `qa:display` session, `mcp-<server pid>`, launches the app there, and returns its name as `display`; `airi_stop`, or a start that fails, stops that session again and no other, so two servers in two worktrees never take down each other's display. A server that crashes leaves its session running. Before it starts its own session, the next `airi_start` of any server tries to stop each `mcp-<pid>` session whose pid no live process holds, and starts anyway when a stop fails. A session whose unit already exited still has its directory, which the stop removes, so each leftover costs one stop; a live server's session is never stopped. If the crashed server's pid has been taken by another process since, its session stays until that process exits; stop it by hand with `pnpm qa:display down --name mcp-<pid>`. A server that itself runs inside a QA display uses that one. Starting the server costs nothing; the app and the display exist only between `airi_start` and `airi_stop`. Closing the client, SIGINT, and SIGTERM tear a running session down. Each session writes `.temp/qa/<timestamp>-mcp-session/` with `app.log`, `requests.jsonl`, and the screenshots.

On 2026-11-09 a stdio client on Linux started a session outside a QA display with the ForBOOTH Live2D directory, sent a message with a scripted ACT reply and received `act`, `turn`, and `tts` events, took a screenshot, evaluated an expression, listed errors, and stopped with a clean teardown that also stopped the `mcp` display.

## Levels

| Level | What it proves | What it cannot prove |
| --- | --- | --- |
| T0 | Unit tests cover local contracts and deterministic behavior. | Integration with a rig or a rendered application. |
| T2 | The real model runs headlessly at a fixed timestep: MMD through `qa:motion3d` (production pipeline, IK, and Ammo physics), Live2D through `qa:live2d-rig` (the ForBOOTH rig, Cubism Core, physics, and pose). | Renderer pixels, complete application behavior, or naturalness. |
| T3 | The Electron app runs from a fresh profile: `qa:smoke`, `qa:app`, the `airi-qa` MCP server, `qa:host smoke`, `qa:bench`, and `qa:stage`. | Statistical confidence from a single rendered run, or visual naturalness. |
| T4 | A person reviews rendered images and clips for appearance and naturalness, later, in [motion review](../../docs/ai/context/testing.md#motion-review); it never gates landing. | An automated, reproducible naturalness score. |

Scores prove direction, size relative to the recipe, release, and detectability above the rig's idle noise. They do not prove naturalness, which remains Luke's visual call.

## Stage gates

The desktop stage gates live in `src/stage/gates.ts`; `src/stage/measure.ts` produces the frame-budget and scenario input. Relative paths resolve against pnpm's `INIT_CWD`: the directory where you typed the command, or the `--dir` directory when pnpm is called with `--dir`.

`pnpm qa:stage capture --port <cdp port> --scenario idle --seconds 30 --out <dir>`
attaches to a running Electron MMD scene and records final humanoid bones after
IK, grants and physics. On Linux, launch the app inside
`pnpm qa:display run --name <name> -- <command>` with a temporary
`APP_USER_DATA_PATH`. `--mode window|desktop` defaults to `window`, `--shots`
defaults to 12 and `--seed` to 1. Seconds must be greater than 0 and at most
120; seed selects the cue timeline and does not reseed the mounted model.

Before it attaches, capture samples the host: load per core, machine CPU use,
and CPU pressure, judged by `decideHostContended`. Load from other work stalls
frames until the [`lab:motion3d gate`](../lab-tools/docs/motion3d/gate.md) refuses the trace with `frame-gap`, so a
contended host makes capture exit 2 with the reading. The captured app is the
target, not outside load: capture reads its CPU seconds through the CDP port
(`SystemInfo.getProcessInfo`, which lists only the app's own processes) and
leaves its share out of the machine CPU use. The load average and CPU pressure
still include the app.
`--wait-quiet <seconds>` (at most 3600) samples every 2 s until the host
calms down, and exits 2 if it stays busy. `--allow-busy` skips the refusal,
for a capture you will not gate, and records the reading. `capture.json`
records the result as `preflight` (`quiet`, `waitedSeconds`, `sample`).

`--collect-before` is an optional measurement protocol, off by default. Before
each recording it requests a full V8 collection of the stage renderer through
CDP (`HeapProfiler.collectGarbage`), waits for it, and lets the frames settle
for one second. This keeps a known product stall out of the motion
measurement: an old-generation collection whose finalization pause lands
inside a frame and produces a 50 ms interval. The stall itself is measured
and reported separately, with idle frame intervals in the running app.
`capture.json` records the choice as `collectBefore`. The flag does not change
what the gate refuses.

Capture waits for a mounted MMD model, checks animation, then warms up for
10 s and waits for a second of standing before starting the recorder.
`idle` observes the existing motion. `walk` posts the shared scenario's
`requestGoal` cues in stage mode, converting leg lengths from the starting
root and clamping to reachable ground. `attach` records without driving cues,
so another command can drive the character, and records gate class `idle`
unless `--class talk` says, before the capture, that it records a speaking turn
(goal 3's rendered turn, judged in the talk class). `--class` applies only to
`attach`. `fixtures/llm/turn-happy.json` is the replay script for that turn: an
ACT `happy` cue and a 411-character reply, about 20 s of replay speech at the
replay server's 0.05 s per character. Other scenario ids refuse with
`scenario-not-drivable`. A walk outside stage mode has the same refusal.
Capture checks `MMDMotionSnapshot.driver`, refusing Classic with
`driver-not-natural`; the motion QA bridge's `driver` and `naturalActive`
fields describe Live2D and cannot establish the active MMD driver.
An absent MMD model refuses with `no-mmd-model`.

Output is `trace.json` (shared v1 contract, `source.level: 'rendered'`),
`shots/NN-<time>s.png`, `capture.json` and `strip.png`. The recorder drains in
600-frame chunks. `capture.json` includes the source URL, scenario, host mode,
frame count, median FPS, median/worst wall-frame intervals, frame-gap fraction,
`frameGap` (the worst motion-time interval, the share of intervals over 1/24 s
and the wall drift, with the gate's limits and the list of limits exceeded;
the stdout summary line repeats them, stderr names a coming `frame-gap`
refusal, and the exit code does not change),
`noticeDismissed` (`true`, `false` or `'absent'` for the optional close action
on the host-capability notice before screenshots),
requested and actual shot times, and `parity.stageOrder` with the recorded
stage lists. The scene must report exactly the pose and surface stages of
`composeMMDStages`, whose ids `capture` reads from
`@proj-airi/stage-ui-mmd/composables/mmd/stage-assembly`; the headless runner
composes through the same assembly. Any other list, an extra,
missing or reordered stage, refuses the capture with
`stage-composition-mismatch` (exit 2) after the first recording, so
`stageOrder` is always `match` in a written manifest.
The strip has six columns, 320 pixels per shot and no text labels.

Shots are evenly spaced at the midpoint of each interval. If more than 0.5%
of recorded wall-frame intervals exceed 1/24 s, capture discards that probe
and records again without screenshots, then replays the cue timeline for
shots. `probeGapFraction`, `shotsPass: 3` and `shotsNote` disclose this;
`attach` remains undriven and does not claim to replay external inputs.
The new trace retains any gaps the renderer produces without screenshots.
Trace and shots are written before
the manifest and strip, so strip encoding failure preserves the measurement.
Median FPS below 20 writes `failure: 'frame-rate-under-20'` and exits 1.
Successful captures exit 0; usage errors, named scene refusals and unsupported
scenarios exit 2. Recorder refusals include `measurement-running`,
`trace-recording`, `invalid-trace-request`, `invalid-trace-event`,
`trace-not-stopped` and `invalid-trace-range`. Broken runs exit 1.
Capture is measurement evidence; scoring and visual review are separate.

| Gate id | Input | Passes when |
| --- | --- | --- |
| `stage-walk-skate` | A walk timeline: `perFrameSeries` (top level or under `walk`) with the columns `mode`, `skate`, and `feetMaxError`, and optionally `skateContact`, one row per frame. | The non-idle frames include `walking`, max `locomotion.skateContact` < 0.05 when the timeline has that column (else max `locomotion.skate` < 0.05), and max `feet.maxError` < 0.05. The contact-point skate is judged because a foot that rolls heel to toe moves its ankle on purpose (owner decision O6, goal 4); with flat feet it equals `skate`. `qa:stage measure --scenario` records it in its rows (appended column), and `stage-gesture-walk` judges it there by the same rule, so a rendered scenario walk is judged on the contact point too. `qa:stage measure --mode` (goal 4 criterion C003's command) records beside its frame timing a `perFrameSeries` with the columns `t`, `mode`, `skate`, `feetMaxError` and `skateContact`, one row per diagnostics snapshot (10 Hz; the `skateContact` column carries the snapshot's `skateContactPeak`, the largest per-frame contact skate since the previous snapshot, so no frame between snapshots is lost), and the hand-off record appends `skateContact` to its columns, so both rendered walks are judged on the contact point; a measure record whose series has no row in mode `walking` (a frame-budget measurement of a character who stands or turns in place) or that has no series gives this gate no input (NO INPUT, not a pass), and records measured before the column existed are read and judged on the ankle as before. Run the rendered walk check with `pnpm qa:stage handoff --model <model> --out <json>`, on Linux inside `pnpm qa:display run --outputs 2 --`: it walks her itself, and this gate judges its record. `measure --mode` issues no goal, so she walks during it only when something else moves her, such as her own wandering, and then this gate judges that walk. `qa:stage capture --scenario walk` cannot walk her for it, because a frame measurement and a motion trace exclude each other on one app: a trace is refused with `measurement-running` while a measurement runs, and a measurement does not start while a trace records, so `measure` fails as incomplete. The contact points come from the rig (the toe bone for the ball, the point under the ankle at the toe's height for the heel); the performer reports only which one carries the foot. A spin about the ball reads 0 under the ball kind while the heel sweeps: that limit is stated in the goal 4 rules. |
| `stage-arm-penetration` | A standing run per model: `model` plus `perFrame` with `t_ms`, `penL`, and `penR`, or a `models.<name>.penetration.left/right.max` summary. | Kinematic `arms.penetration` max is 0 over at least 30 s on every model. `clothContact` is printed for information only. |
| `stage-frame-budget` | `measure` records (`result` with `mode`, `fps`, `p95StageMs`, `p95FrameStageMs`, `readbackMs`, and `frames`), any number of single records and pairs files. | At least 3 complete window/desktop pairs; no judged run has `valid: false`; every judged run carries `source`, and all of them agree on its `gitSha`, `platform` and `model` and on `seconds`; every desktop per-frame p95 of AIRI stage time (`p95FrameStageMs`) <= 4 ms, with the sum of the per-stage p95 (`p95StageMs`) printed for information only; median desktop/window FPS ratio >= 0.9; every desktop readback mean <= 1 ms; median per-pair (desktop readback max - window readback max) <= 1 ms. |
| `stage-gesture-walk` | A `measure --scenario gesture-walk` record (`kind: 'stage-scenario'`) with the snapshot `series`. | Over the samples from the playClip post to the stopClip post: the clip plays on the upper layer during `walking` for at least the larger of the record's `seconds` (12 by default) and 10 s, so a record with a short `seconds` field cannot pass on a short walk; max `locomotion.skateContact` (or `locomotion.skate` in a record without that column) < 0.05 and max `feet.maxError` < 0.05 over the non-idle samples; `locomotion.enabled` is true on every sample; the clip is on the upper layer in at least 80 % of the samples; the run is valid. |
| `stage-handoff` | A `handoff` record (`kind: 'stage-handoff'`) with its `perFrameSeries` (the appended `skateContact` column optional). The same series is a walk timeline, so `stage-walk-skate` judges the foot contact of the crossing. | The scenario ran; the camera origin (`world.originX`) went to another display's and back, so the stage window followed her once each way; she reached both goals within 0.2 model units, settled at the last one, and no leg timed out; her placement rectangle lies inside the window; no root step between two samples is larger than 10 % of the first leg or goes against the walk by more than 0.05 model units, so nothing teleported her. |
| `stage-action-preempt` | A `measure --scenario action-preempt` record with the snapshot `series`. | The clip performs on the full layer with at least one `playing` sample; `locomotion.enabled` is false and `director.pendingGoal` is set on every `playing` sample; `action.performing` clears after `stopClip` was posted, not on its own before it; the held goal is issued (pending cleared, `director.goalX` set) within 3 s after that; it is the goal the clip held, she leaves `idle` while it is her goal, and the director ends it `arrived` (its `goalEnd`, within its own arrival tolerance) closer to it than she started; library travel can start its turn to face on the update after the arrival, so the mode there is not judged; the per-frame p95 of AIRI stage time over the run (`measurement.p95FrameStageMs`) is <= 4 ms, with the sum of the per-stage p95 printed for information only; the run is valid. Samples in phase `settling` are counted but not gated, because the director keeps the gait on while she stops walking. |

- `gate` prints `<gate id>: PASS`, `FAIL`, or `NO INPUT`, each followed by its checks with the measured values. Exit codes: 0 every gate with input passed, 1 a gate failed, 2 usage error, unreadable or unrecognised evidence, or no input for any gate. In an acceptance script, name the gates that must be judged with `--require <gate id>[,<gate id>...]`: `gate` then also exits 2 when one of them has no input and no gate failed. Without it, a gate with `NO INPUT` does not change the exit code when another gate passed.
- `gate` takes several evidence files, so two collections gate together. A run with an `n` pairs with the run of the same `n` in the same file. Standalone `measure --port` records have no `n` and pair in the order given: the first window record with the first desktop record, and so on. `stage-frame-budget` judges the complete pairs only. Its `pairs` check lists each run without a partner and the number of `failures` each file recorded, and neither fails the gate; a run measured twice under one file, mode and `n`, or a standalone record given twice, does. Its `same-subject` check fails a run without `source`, so measure again instead of gating a record from before the field existed, and names each run with a dirty checkout without failing it. The todo 1 evidence names the window `classic` and the desktop stage `spike` and holds no `p95FrameStageMs`; `gate` accepts only the modes `window` and `desktop` and refuses it.
- Every `measure` record says what it measured in `source`: `gitSha` (the commit of the checkout the tool ran from), `dirty` (tracked files differed from that commit; untracked files do not count), `platform`, `arch`, `cores`, and `model`. With `measure --pairs --model`, `model` is `sha256:<digest>` of the model's content, computed once from the files on disk: of the file itself, or of every file in the folder when the model is imported as its folder (a folder, `.pmx`, or `.pmd`). Otherwise it is `key:<loaded model key>`. A pairs record carries `source` at the top level, where `model` is null with `--profile`, and in each run.
- `measure` reads the frame measurement through the motion diagnostics BroadcastChannel of the stage target (`#/` for window, `#/stage` for desktop) while the real OS cursor circles over the character, so the hit-test readback cost is part of the readback numbers. Both host pages take the cursor from the main process, so a CDP pointer would never trigger a readback. One long-lived process moves the cursor: JXA `CGWarpMouseCursorPosition` on macOS (no Accessibility trust needed), PowerShell `SetCursorPos` on Windows, and on Linux inside a `pnpm qa:display` session `scripts/linux/kwin-pointer.py play` with the whole circle as one table through KWin's EIS. A Wayland page cannot read its window position, so on Linux the circle is placed on the one shown KWin window whose client size equals the page's inner size; with none or several the run fails. Elsewhere CDP moves are used. The record notes the method (`load.pointer.method`: `os`, `kwin`, or `cdp`). AIRI stages are every timed stage except the three-mmd internals, the three-vrm internals and `render` (`MMD_ENGINE_STAGES` in `@proj-airi/stage-ui-mmd/composables/mmd/frame-metrics` and `VRM_RENDERER_STAGES` in `@proj-airi/stage-ui-three/composables/vrm/frame-meter`).
- `measure` records two p95 figures of the AIRI stages. `p95StageMs` is the sum of each stage's own p95. `p95FrameStageMs` is the p95 of each frame's summed AIRI stage time over the run. The two differ because the stages' slow samples rarely fall in the same frame. `detail.frameStageMs` holds that per-frame total as `meanMs`, `p95Ms`, and `maxMs`. A scenario record has both figures under `measurement`. The object lacks `p95FrameStageMs` when the measurement held no per-frame total, and `measurement` is null when no measurement arrived. The gates judge `p95FrameStageMs` against the 4 ms limit, as the owner decided on 2026-12-27 ([#688](https://github.com/lschneiderny/airi/issues/688)), and print `p95StageMs` for information. The sum is not a statistic of any frame: it can sit above or below the per-frame p95, and it grows with the number of stages. `gate` refuses a `measure` record without `p95FrameStageMs` and exits 2; measure again with a current build. `stage-action-preempt` fails a scenario record without it.
- `measure` measures an MMD or a VRM model. The VRM model times its frame steps only while a measurement runs: `vrm.travel` (the stage host's goal and the director), `vrm.motion` (Natural's pose and attention), `vrm.frameHooks`, `vrm.runtimeHook`, `vrm.footMeasure`, `vrm.placement`, `vrm.blink`, `vrm.lipSync`, and `vrm.emote` count as AIRI work; `three-vrm.materials`, `three-vrm.humanoid`, `three-vrm.lookAt`, `three-vrm.expression`, `three-vrm.nodeConstraint`, `three-vrm.springBone`, and `render` (the time from the end of the model's update to Tres's after-render hook: the other components' before-render work and the draw) are renderer internals. The window stage's VRM hit test renders the scene into its own target and reads the pixels back synchronously; that whole read is its readback time. The desktop stage reads its canvas for every renderer.
- An attempt is incomplete when the pointer playback failed, when no finished measurement arrived, when no snapshot showed it running, when the model key changed during the run (a rig switch or an unload starts new metrics, so no frames carry over), when it holds no frames, no timed stages, or no per-frame stage total (`frameStageMs.p95Ms`, which an app from before the figure existed does not report), or when no hit-test readback was recorded. It counts against `--attempts` and is repeated with the pointer circle placed again. The record of a later complete attempt keeps it in `discarded` with the verdict `INCOMPLETE` and its `reason`. When the last attempt is incomplete, the run fails and has no measurement record: `measure --pairs` lists the launch under `failures` with the last reason, and `measure --port` exits 1 without writing `--out`.
- Before each attempt `measure` waits up to 5 minutes for a calm host, by the rule its launches wait for (`decideHostContended`: load per core, machine CPU use, CPU pressure). It reads the measured app's CPU through the CDP port, as `capture` does, and leaves it out of the machine CPU use; the load average and CPU pressure still count the app. On macOS a running `vitest`, `tsc --noEmit`, or `vue-tsc` process also keeps it waiting. A host that stays busy fails the run with the last reading. During the window the same reading runs back to back over 5 s each, and the attempt keeps the readings in `load.host`, each with its verdict `contended`. The last reading ends with the window, and is dropped when it is shorter than 1 s. A 1 Hz sidecar records the load average and `pgrep` hits, and one `ps` top-8 CPU listing is taken halfway. An attempt with a contended reading or a `pgrep` hit is `INVALID-CONCURRENT-LOAD` and is repeated up to `--attempts`; discarded attempts stay in the record, and the record has `valid: false` when the last attempt was invalid too. Only macOS reads the host process table here. On Linux and Windows the sidecar records no `pgrep` or `ps` data and `psBackground` stays `null`. On Linux agent QA never reads the names or command lines of the user's processes.
- `AIRI_STAGE_HOST` works only in a development build (`stage-tamagotchi dev`); a packaged build ignores it and obeys the Desktop stage setting.
- `measure --port` attaches to an app started with `APP_REMOTE_DEBUG=true`, `APP_REMOTE_DEBUG_PORT`, and `AIRI_STAGE_HOST=<mode>`, with an MMD or VRM model mounted. `measure --pairs` refuses to start while its worktree already runs an Electron session, before the first wait for a calm host, because each run's teardown kills every app process of the worktree. For every run it opens an app session like `qa:smoke` (`AppSessionCore.open`), copies `--profile` (onboarding done, MMD model selected) into the session's local profile in `.temp/qa-profiles`, launches `stage-tamagotchi dev` with `AIRI_STAGE_HOST` set to window, then desktop, for each pair, waits for the model, settles for `--settle` seconds, measures, and tears the run down like T3. Each launch keeps a run folder under `.temp/qa` with its `app.log` and a `run.json` that holds its outcome, and every run and failure in the record names it in `runId` (null when the launch got no folder); its profile is removed after the teardown. With `--model <MMD or .vrm model>` in place of `--profile`, each run starts on a fresh onboarded profile on its stage host instead, as `handoff` does (the desktop stage enabled the way the setting saves it), and imports the model; a `.vrm` file is imported as VRM, anything else as MMD, and the record names the `format`, not the path. It writes `--out` after every run, before that run's app is torn down. A broken run is listed under `failures`, and the collection goes on. It ends early, with the reason in `stopped`, when the host stays busy for the 30 minutes before a launch (`host busy`, with no failure for the run it did not launch) when a teardown fails or leaves processes, which it logs (`teardown`), or on a signal (`signal`). `stopped` is null otherwise. `measure --pairs` exits 0 when every run has a valid measurement, 130 after a signal, else 1. It exits 2 when `--out` exists, unless `--resume` continues that record. `--resume` needs an existing `--out` and exits 2 without one. A resume clears `stopped` until the resumed collection ends. It keeps every valid run and measures each mode and pair without one, in ascending pair order, window first; a new run replaces the invalid one, and a valid run removes the `failures` of its mode and pair. The run folders of the replaced attempts stay. A higher `--pairs` adds pairs; a lower one exits 2. So does a file that is unreadable, holds another kind of record, or differs in `source.gitSha`, `source.dirty`, `source.platform`, `seconds`, `profile`, `format`, or, with `--model`, the digest of the model's files; the message names the difference. With `--profile` only the path is compared, so when the profile's selected model has changed, the resumed runs carry another `source.model`. The gate's `same-subject` check compares the judged runs, which are those in complete pairs, and fails when their models differ. On Linux, run it in a QA display: `pnpm qa:display run --name <name> -- pnpm qa:stage measure --pairs 3 --model <model> --out <json>`, then `pnpm qa:stage gate <json>`.
- SIGINT, SIGTERM, and SIGHUP end every `measure` at once, also while it connects, waits for a calm host, or measures, and it exits 130. `measure --pairs` first writes the record so far, then tears its app down. The teardown has until 45 s after the signal; past that the command logs the processes still present and exits. Continue the collection with `--resume`. An attached `measure` writes no record. A second signal changes nothing.
- `measure --scenario` attaches like `measure --port` and needs the clip imported for the mounted model. It waits for her to stand still, starts the frame measurement, requests a walk goal 600 DIP away toward the side with more ground, and posts `playClip`: `gesture-walk` one second into the walk, `action-preempt` on the first `walking` sample. Library travel spends only about 1.4 s of a leg in `walking`, and a stop finishes her current step, so a clip posted later holds a goal she then reaches before it plays; the held goal would arrive on the update it is issued, between samples. `gesture-walk` loops the clip (a looping `debug` request skips the 4 s gesture repeat cooldown, not the ownership rules) and walks her back and forth between the start and the goal until the clip has played on the upper layer while walking for `--seconds`, or for six times that plus 10 s, then posts `stopClip`. A 600 DIP leg spends only about 1.4 s of its starting, walking, stopping, and turning in mode `walking`, so the default 12 s span takes about nine legs. `action-preempt` plays the clip with its own loop setting, requests the goal again at the first performing sample, posts `stopClip` after `--seconds` of playing, and records until the held goal is issued and the walk to it ends, at most 30 s. The frame measurement still stops 500 ms after the goal is issued. `resume` holds the goal the clip held at `stopClip`, the issued goal and her root when it was first seen, and the director's `goalEnd` where it cleared. Every snapshot is one series row (`t` in ms since the playClip post, `mode`, `enabled`, `skate`, `feetMaxError`, the performing name, layer and phase, `pendingGoal`, `goalX`); a gate failure names the offending rows as `#<row> (t <s> s)`. A refused request is recorded in `refusal`, and a stop that no goal followed within 10 s in `timedOut`. `measure` writes such a record and exits 1. The scenario gates fail such a record with that reason and judge nothing else in it. A `refractory` refusal with a retry time, which an earlier attempt that played the clip causes, is waited out and the attempt repeated, at most `--attempts` times. The calm-host wait and the concurrent-load sidecar are the same as for the frame measurement.
- `handoff` runs its own app session, like `qa:smoke`: a fresh profile with the desktop stage enabled, the model imported, and a teardown. On Linux it starts only inside a QA display session. Start one with two outputs: `pnpm qa:display run --outputs 2 -- pnpm qa:stage handoff --model <model> --out <json>`. It moves the session pointer to two positions first, because a KWin session reports the cursor as live only after the pointer has moved, and hand-off is off until then. It then waits for `world.reach` to list more than one ground line, requests a walk goal in the middle of the nearest ground line she is not on, then a goal back to where she started, and records every snapshot. A `.vrm` model walks the VRM stage; any other model is imported as MMD, and the record names the `format`. Each leg ends on the first snapshot on which she has settled: idle with no director goal and no held goal, which includes her arrival turn because both scenes report `turning` until it is made, and on MMD with the library's legs handed back (`locomotion.weight` 0). A leg whose walk does not start, or that does not settle within `--seconds`, ends the walk as timed out, with every sample kept. A leg that settles more than the gate's arrival limit from its goal, as a dropped goal leaves her, ends the walk with that as its `refusal`. A snapshot without `locomotion` or `feet` is counted in the leg's `unmeasured` and left out of `perFrameSeries`; `detailSeries` keeps it with nulls for what was not measured, so no measurement reads as zero. Beside `perFrameSeries`, `detailSeries` holds every snapshot with the travel source, root x, z and yaw, speed, weight, each foot's error and pivot, the share of feet planted, the director's goal, reason, urgency and held goal, the arrival tolerance and how the last goal ended (`locomotion.goalEnd`, the director's own decision: `arrived`, also when a new goal starts on the same frame, `replaced`, `held`, `cancelled`, `placed`, `cannot-walk`, or `short`, a cursor chase or visit that ended within its stop distance). `legs` lists each leg's goal, settle time, unmeasured count and last goal end. All distances are the format's own model units, so the 0.05 limits are far stricter for MMD's units than for a VRM's meters. The run directory keeps `handoff.json`, `stage.png` (the stage window after the walk), `display-away.png` and `display-back.png` (every output of the QA display after the first and the second leg, which shows the display she is on; written only when the session can capture), and `app.log`. `handoff.json` and `--out` are written before the teardown. A run that could not walk records its reason as `refusal` and exits 1. A signal ends the walk with a `refusal`, gives the teardown 45 s, and exits 130. Pass a model folder with one `.pmx`: the importer takes the first model file of a folder.
- The director refuses every action as `asleep` while the desktop activity sensor reports a long idle time. On a host where nobody touches the input devices during the run, keep the activity sensor fresh, or the scenario only records the refusal.
- Keep the desktop undisturbed during a measurement: the frame rate is the measured value.
- Tests: `pnpm -F @proj-airi/qa-tools exec vitest run --project node src/stage`. The fixtures in `fixtures/stage/` are minimal copies of the plan's real evidence, and each names its `source`.
- `measure --pairs` launches the app through the same pnpm resolver as the app sessions and doctor. The resolver finds pnpm's own `.tools` layout under `PNPM_HOME`, a JS `npm_execpath`, or a standalone pnpm binary of the pinned version, such as the one mise installs, through the `dist/pnpm.mjs` beside it. It finds that binary from `npm_execpath`, from `npm_config_node_gyp`, or in a `PATH` directory, so a script started with `pnpm exec`, which sets neither variable, resolves it too.
- `stage-frame-budget` passes its readback-max criterion with little margin, because the asynchronous read's buffer copy still stalls occasionally. If it fails again, the next fix is a CPU silhouette mask, not a threshold change. The gates and the stage architecture are recorded in [the full-screen stage ADR](../../docs/ai/adr/2026-10-31-fullscreen-stage-and-locomotion.md).

## T2-3D body motion

### Run

```bash
pnpm qa:motion3d run --model "/path/to/model.pmx" --scenario idle --seed 1 --seconds 60 --out .temp/qa/idle-1
pnpm qa:motion3d run --model "/path/to/model.pmx" --scenario walk --seed 1 --seconds 30 --warmup 10 --out .temp/qa/walk-1 --verify-determinism
```

The Node runner loads an external PMX, initializes the shipped Ammo backend,
and composes the production Natural adapter, stance director, body stages,
IK, grants, physics and shared motion-trace sampler. Its body, sampler and
stages come from `MMDStageAssembly`, which composes them with
`composeMMDStages`, the same composition the scene registers; the stages this
level does not run (Classic gaze and face, lip-sync, bone and surface morphs)
keep their ids and slots and do nothing, and `omitted` names that work. Body
blinks and planned gaze shifts are recorded as `marker` events labelled
`blink` and `gaze-shift:<amplitude>:<signed yaw>:<goal kind>` (degrees; the
yaw is signed explicitly, positive toward the character's left), because the trace v1 reader accepts no
other new event kind. The performer's act feedback and rest directive are
recorded the same way, as `act:<id>:<playing|finished|cancelled>` and
`rest:<none|rest|doze>` on each change; neither appears without a producer. A
scenario with an idle drive also records the idle scheduler's own reports (Natural's
`NaturalIdleActivities`, read from the adapter after each frame's advance) as
`idle:<kind>:<start|end>`, one start and one end per behaviour; a run without a
drive has none. It opens no window and
needs no GPU. Models and textures remain outside the repository. The optional
load and gaze integration tests use `AIRI_QA_MMD_MODEL` when set.

`--model`, `--scenario` and `--out` are required. Scenarios are `idle`,
`idle-drive`, `music`, `music-beat`, `gaze-shift`, `speak`, `talk`, `speak-phrases`, `gesture-under-clip`, `emotions`, `walk`, `settle`, `jump`,
`performance`, `performance-attention`, `walk-mood-arc`, `touch`, `sleepy-no-clip`, `emotion-bands`, `touch-sides`, `emotion-compose`, `idle-acts`, `idle-self-touch`, `idle-hands`, `idle-postures` and `idle-scripted`. Seed defaults to 1;
duration and warm-up default to the scenario's values (10 s warm-up).
Scored duration is capped at 120 s, except for `walk-mood-arc` (150 s), `emotion-bands` (200 s), `touch-sides` and `emotion-compose` (50 s each) and the idle-class `idle`, `idle-drive`, `music`, `music-beat` and
`sleepy-no-clip` scenarios, which accept up to 600 s (owner decision O1, goal 4: a ten-minute idle). A
600 s run is about five times a 120 s run in wall time and output size.
Relative paths resolve against `INIT_CWD`.
A scenario may set an idle drive (`idleDrive`, `src/t2-3d/idle-drive.ts`): the
runner hands it to the Natural adapter before the first frame, as the app's scene
does, and records its name and values in the trace source detail as `idleDrive` and
`idleDriveValues` (and so in `summary.json` provenance). Like the scene, it adds
the whole-body kinds the loaded rig cannot perform as `unreachable`
(`idleKindsOutOfReach`); the recorded values stay the scenario's. The runner
drives idle through a `CharacterMind`, as the app does: its clock is the run's
time, its seed derives from the run's seed, the adapter's idle reports go to
the mind, its idle intents return to the adapter as orders, and before each
Natural advance it sends `idle-wake` when `nextIdleWakeAt` is due. Without a
drive the view stays dormant and the mind decides no idle act. The same mind
draws every cursor episode: the adapter's cursor reports go to it, and its
`cursor-episode` intents return to the adapter as orders for the next frame.
Scripted away edges also reach this mind; the director reads its body `away`
answer, preserving away-sensitive stance markers such as `sleepy-no-clip`.
Nine scenarios set a drive,
each with the product's documented neutral drive (all mood fields 0, sleepiness 0,
solitude 0, no music except in `music` and `music-beat`, sleep allowed) and the whole-body capability the MMD
scene declares (`body: true`, rules amendment 9; without it she never settles,
rests, dozes or draws a whole-body kind). At rate 1: `idle-drive` (`qa-neutral-day`, the
user present; C001), `music` and `music-beat` (`qa-neutral-day`, the user present with music
playing) and `sleepy-no-clip` (`qa-neutral-day-away`, the user
away at its 40 s cue; C004). At rate 0, so only the scenario's cued plays start
an act: `idle-acts`, `idle-self-touch`, `idle-hands`, `idle-postures` and
`idle-scripted` (`qa-cued-acts`). Every other scenario sets none. `--acts off` (default `on`) sets no idle drive, so the
idle scheduler stays inert, as the companion that `lab:motion3d report idle-acts --pair`
compares against; it is recorded as `acts: 'off'` in the trace source detail, and
`on` records nothing. On a scenario without a drive the switch changes nothing but
that record.
`--walk-style key=value,...` walks with that `GaitStyle` instead of the one her mood gives (keys as in
`GaitStyle`, the angles `elbowCarry`, `armOut`, `lean`, `head`, `wristCarry` and `fold` in degrees, unnamed keys neutral, a value outside `GAIT_STYLE_BOUNDS` refused). `--mood=valence,arousal,tension`
holds the mood the body reads until the scenario's first `mood` cue (use the `=` form, since a negative value would read as a flag), and
`--energy <0-1>` sets the user energy until the scenario's first `energy` cue. Each is recorded in the trace source
detail when set, and each leaves the trace byte-identical when absent. They exist to review walk styles.
`--pep <0-1>` hands Natural that [pep](../../docs/ai/context/glossary.md#pep) for the whole run, where the app hands it
the active card's; it defaults to 0, the calm Natural. A pep above 0 is recorded in the trace source detail as `pep`,
so `frames` and `clip` re-run it; 0 records nothing, so `--pep 0` and no option give byte-identical traces.
`--fault <name>` breaks one generator on purpose, for the motion review's word examples (`lab:motion3d review examples`).
A fault wraps one body pose stage of the runner and changes what that stage writes to the bones it names: it scales the
motion about its slow average, holds it in steps, lags it, or adds a fixed turn. The faults and what each breaks are in
`src/t2-3d/runner/faults.ts`. Only the headless runner applies one, so no card or setting of the app can reach it. A
fault is recorded in the trace source detail by name and read back by `frames` and `clip`; without it the trace and the
pose recording stay byte-identical. Bones that copy a named bone through a grant, such as twist helpers, change with it.
These flags, with `--scenario`, `--seed`, `--seconds` and `--warmup`, are the run recipe (`src/t2-3d/runner/recipe.ts`,
exported as `@proj-airi/qa-tools/t2-3d/runner/recipe`). It owns how each one is parsed, recorded in the trace source
detail, read back from a stored run, and labelled; a new knob goes there, and the runner, `lab:motion3d frames`, `clip`
and the reports pick it up. The `lab:motion3d matrix` still builds its own run arguments.
An existing output directory is refused with exit 2.
Measured on 2026-11-12 on both rigs and every scenario (two timings each), a run uses one core ((user + sys) / wall 1.01 to 1.10) and peaks at about 0.95 GB (first rig, 0.5 to 0.6 GB on the second) plus about 0.3 GB for its pnpm and tsx launchers. Each run creates:

- `trace.json`: shared trace v1, including warm-up, scenario events, source
  revision, asset hash, stages, clock policy and omitted work.
- `pose.json` and `pose.bin`: the [pose recording](#pose-recording) of the same
  frames, for a player that shows the run again on the model.
- `summary.json`: `motion3d-run-summary` v1 with provenance, scored per-stage
  mean/p50/p95/p99/max timings, pose and AIRI p95 sums, per-frame arm
  penetration, cloth contact, foot skate, foot error and contact-point skate
  (`perFrameSeries` columns `t_ms`, `mode`, `skate`, `feetMaxError`, and the
  appended `skateContact`, `rootSpeed`, `feetErrorL` and `feetErrorR`), and `collisions`: the
  performer ticks, warm-up included, on which an arm had no clear pose and kept
  its previous one. A run with any such tick writes its outputs and exits 1.
  It also carries `corrector` (`capHits`, `guardScans` and `holds`: the arm
  ticks, warm-up included, on which the corrector's 6 degree cap bound, its
  guard scan began, or it held the arm), `owned` (clip ownership per mask group,
  one row per scored frame), `ownership` (per scored frame: the largest angle
  between a written local rotation and the clean pose per written group, in
  radians, the gesture-layer weight per arm, and the nine displayed arm angles
  per side with their rest values, in degrees) and `clip` (only with the
  synthetic claim clip: per scored frame, its analytic rotation of the right
  upper arm, lower arm and hand relative to their trace parents, in the trace
  basis, or null while it has no weight). With `--clearance` it also carries
  `clearance`; see [Arm clearance](#arm-clearance). With `--secondary` it also
  carries `secondary`; see [Secondary motion](#secondary-motion).
- `run.json`: the standard QA manifest with command, environment, source
  revision, artifact hashes and result.

Stdout is one JSON line with `ok`, `runDir`, `frames`, `wallMs` and `realtime`.
Wall time measures the simulation loop, including warm-up, and excludes model
initialization and serialization. Stage percentiles and diagnostic series
cover scored frames only. Summary times start at zero and advance by
1000/60 ms; a 30 s run's last sample is at 29,983.33 ms, so the arm gate's
30 s span requirement needs a longer run. Only a walk summary with actual
walking frames belongs in the walk gate. Headless timings never qualify as
rendered frame-budget evidence.

Every frame advances exactly 1/60 s. Director and Natural clocks derive from
the frame index; the trace's wall channel equals its accumulated motion time.
The seed selects the scenario timeline and model key `qa-<seed>`. Fresh
instances are built for each run. For the same model, scenario, seed, options,
revision and dirty state on the same host/runtime, `trace.json` is byte-identical.
It contains no measured wall-clock values. `--verify-determinism` builds and
steps a second fresh runtime, compares the rotation/root/channel block hashes,
and fails with exit 1 on a mismatch. This does not claim determinism across
CPUs, Node versions or Ammo builds.

The image boundary returns inert textures and omits image callbacks, toon
rotation and alpha inspection. This level also omits Classic gaze/face,
Natural face surfaces, lip-sync, expression bone morphs, surface morphs,
touch hit-testing, overlays, animation clip layers and rendering. It sends
touch, emotion, gesture and chat cues to its character mind through the app's
conductor and speech cues through Natural's voice input; it adds no arm
gesture behavior. It cannot judge skinning, silhouettes, materials, camera framing,
window integration or perceived naturalness. Exit codes are 0 completed,
1 run or determinism failure, 2 invalid arguments or setup refusal, and
130 interrupted.

### Pose recording

A trace holds the humanoid bones, 53 on the QA rig. That is enough to score a
run and too little to show it: the twist bones, the grant bones and the other
helpers that carry skin are missing. The pose recording holds the pose itself,
so a player can show a stored run on the model with no motion code, also when
no checkout can run it again. `diff`, the block hash and every score read the
trace only.

`pose.json` is the header, `PoseRecordingV1` in `src/t2-3d/pose-recording.ts`
(exported as `@proj-airi/qa-tools/t2-3d/pose-recording`). It names the run
(scenario, seed, commit), the model's hash, every bone and morph of the model
in order, the rate, the frame count, the warm-up length, the bones physics
owns, and the bones and morphs that have a track. `pose.bin` is one block of
little-endian float32 values:

- The base: the local rotation and position of every bone, then every morph
  weight, on frame 0.
- Per frame: the mesh's own rotation and position, because a walk moves the
  mesh and not a bone, then the values of each track.

A bone gets a rotation track or a position track on the first frame its value
leaves the base, and a morph gets a track the same way. A bone or a morph
without a track keeps its base value for the whole run. The frames are the
trace's frames: 60 a second with the warm-up, frame `n` at `n / 60` s.

Bone values are local. They are read once grants and IK are solved and before
physics runs, so they are the pose that the run's own physics step read. A
physics-owned bone (hair, cloth) has no track. A bone that the model evaluates
after physics (`TransformAfterPhysics` in the PMX; Chisa and Aemeath have 12
each, on the shoulders and the legs) reaches its rotation only at the end of
the frame, so those bones have a track of their own, `afterPhysics`.

A player needs no grant or IK solver. For each frame it calls
`applyPoseFrame(recording, frame, mesh)`, which sets the mesh, every bone that
physics does not own and the morph weights. It then steps its own physics and
calls `applyPoseAfterPhysics(recording, frame, mesh)`. `parsePoseRecording(header, bytes)`
reads the two files and refuses a header and a block that do not fit.

The rate is the runner's 60 Hz and the values are float32, because that
measures about half of the 10 MB a minute the recording was meant to stay
near. Measured on 2026-12-05 on the six QA rigs, with `walk` and `idle` at
their defaults (60 s scored after a 10 s warm-up, 4,200 frames):

| Rig | Bones | Physics-owned | Bones with a rotation track, `walk` / `idle` | MB per minute of frames, `walk` / `idle` | `pose.bin` of the run, `walk` / `idle` |
| --- | --- | --- | --- | --- | --- |
| Chisa | 1,117 | 874 | 77 / 74 | 5.36 / 5.18 | 6.28 / 6.08 MB |
| Aemeath | 915 | 655 | 77 / 74 | 5.36 / 5.18 | 6.28 / 6.07 MB |
| Ellen | 487 | 274 | 80 / 77 | 4.84 / 4.67 | 5.66 / 5.46 MB |
| Elysia | 567 | 349 | 80 / 77 | 4.84 / 4.67 | 5.66 / 5.46 MB |
| Vivian | 479 | 322 | 89 / 86 | 5.36 / 5.18 | 6.26 / 6.06 MB |
| Carlotta | 620 | 404 | 85 / 82 | 5.13 / 4.95 | 6.00 / 5.80 MB |

Every run also has three position tracks: the groove bone and the two leg IK
targets. A track for every bone that physics does not own (157 to 260 on these
rigs) would take 9 to 15 MB a minute for the rotations alone. A 16-bit
rotation rounds a bone by up to 0.0035 degrees, more than the 0.001 degrees
the test below holds, and half the rate would make the player interpolate, so
neither is used.

`src/t2-3d/runner/run.test.ts` records a walk, applies each frame to a freshly
loaded model and compares every bone that physics does not own with the run's
own. It needs `AIRI_QA_MMD_MODEL` and runs under `pnpm qa:test:model`. On
Chisa the largest turn is 0.0000077 degrees and the largest offset 0.0000013
model units.

Limits:

- The recording has no face. The runner drives no morphs, so every weight is 0
  and no morph has a track.
- An after-physics bone that follows a physics bone holds the run's physics in
  its track, not the player's. None of the six QA rigs has one. Only the
  rotation of an after-physics bone is recorded.
- `--verify-determinism` does not compare the recording.

### Simulated capture

The pose recording leaves hair and cloth to the player's own physics, so a
player shows what today's solver does with the run's body motion, not what the
run's physics did. `qa:motion3d capture` takes the arguments of `qa:motion3d
run`, plus `--hang <degrees>` (0 to 30) for the secondary solver, and writes
the run's pose recording beside a simulated capture of its final skeleton:

```bash
pnpm qa:motion3d capture --model "/models/rig.pmx" --scenario walk --seed 1 --seconds 20 --warmup 10 --solver secondary --hang 0 --out .temp/qa/walk-hang0
```

The capture reads the runner's read-only `onFrame` hook after each frame's
whole pipeline step, so the run, its trace and its pose recording are the ones
`run` writes for the same arguments. It takes no measure:
`--verify-determinism`, `--clearance` and `--secondary` stay with `run`.
Before it writes anything, the capture reads itself back as a replay does, so
a run that cannot be replayed, such as one whose physics wrote a non-finite
value, fails there and not at import.

`simulated.json` is the header, `SimulatedCaptureV1` in
`src/t2-3d/simulated-capture.ts` (exported as
`@proj-airi/qa-tools/t2-3d/simulated-capture`). It binds the capture to its
run: the model's hash and bones, the scenario, its version and the recipe's
knobs, the commit and the dirty flag, the physics and its hang setting, the
SHA-256 of the run's `pose.bin` and of its header, and its performer digest (`performerSha256`, the pose fed to physics), the clock, the
time of the capture, and the production stages the runner omits, such as
surface morphs. `simulated.bin` is little-endian float32: every bone's local
rotation and position at the end of frame 0, then per frame the rotation of
each bone with a rotation track and the position of each bone with a position
track. A bone gets a track only if its value moved during the run, so the
capture holds physics, the bones solved after it and anything else the step
wrote, such as an after-physics grant's move. Frames include the warm-up.
`sealCapture` seals the capture: its `sha256` hashes the rest of the header,
with its keys sorted, and the float block, so a relabelled setting, a moved
track or a block of another run of the same length is refused.

A player sets a frame with `applyPoseFrame`, for the mesh's own pose and the
morph weights, then `applySimulatedFrame`, and steps no physics and solves no
bone, so any frame shows the run's final skeleton however it was reached.
`parseSimulatedCapture` refuses a header that does not hold together and a
float block of another length, `checkCaptureBelongs` a capture whose header
does not match the pose recording beside it, and `checkReplayPair` two
captures of another model, recipe or clock, or of different body motion
before physics. `checkReplaySide` in
`@proj-airi/qa-tools/t2-3d/simulated-capture-check` also checks the seal and
the pose recording's float block and header against the hashes the capture
names. The
[motion review site](../../apps/motion-review/README.md#replaying-captured-runs)
plays two captured runs side by side.

On Chisa the secondary solver's walk moves 962 bones' rotations (874 of them
physics-owned) and 3 positions: 15 KB a frame, so 28 MB for a 30-second run
with its 10-second warm-up. `apps/motion-review/src/player/recorded-replay-rig.test.ts`
(under `pnpm qa:test:model`) runs a walk with and without the capture and
requires the same trace blocks, the same pose recording and the same skeleton
on every frame; it then replays the second of most hair motion on a model
without physics, in order and by seeks, steps back and loop wraps, and
requires the run's own float32 values on every bone.

### Arm clearance

```bash
pnpm qa:motion3d run --model "/models/rig.pmx" --scenario idle-drive --seconds 40 --out .temp/qa/idle-clearance --clearance
```

`--clearance` measures how often the arms pass through her body and clothing,
and adds a `clearance` block to `summary.json`. The module is
`src/t2-3d/clearance/`. Before the run, it loads a second copy of the model and
classes each triangle by the dominant bones of its corners: upper or lower body,
rigid or simulated cloth (two corners on bones that a simulated rigid body
drives), head, or hair. A triangle leaves the test when the arm wears it: when
a corner carries more than 2 % arm-bone weight, when a corner lies within 1.25 measured
sleeve radii of the bind-pose arm from the middle of the upper arm down, or
when the arm's centreline crosses it after the copy has stood 3 s in the bind
pose with physics on. A triangle with a corner on a bone outside the body's regions,
such as a prop, is not tested.

During the run it reads every second scored frame (30 Hz) through the
runner's read-only `onFrame` hook. It skins the tested vertices on the CPU from
the posed bones, physics-driven bones included, and tests three segments per
arm against the triangles: the middle of the upper arm to the elbow, the elbow
to the wrist, and the wrist to the base of the middle finger. A frame is
pierced when a segment crosses her body or clothing below the neck. The block
reports `piercedShare`; the share of frames crossed per class (`byClass`, head
and hair included), per segment and per material (`topMaterials`, the five most
pierced); `depth`, the share of the arm from the shoulder beyond the first
crossing (median, 90th percentile, and `deepShare`, the share of frames deeper
than 0.25); `episodes`, runs of pierced frames joined across one clear sample
(count and longest in seconds); `upperArmDeg`, the upper-arm angle from
vertical (mean, 10th and 90th percentile); and `cloth`, the simulated cloth's
travel per sample with the hips' travel removed (median and 99th percentile of
each sample's 99th percentile) and the mean share of cloth vertices that
reverse direction between samples. The performer's ticks without a clear arm
pose stay in `collisions`.

The measure writes nothing to the run: a run with `--clearance` has the same
trace as one without, and `--verify-determinism` replays without the measure.
It counts centreline crossings, not sleeve-surface overlap, so a sleeve that
overlaps her coat while its arm's centreline stays outside is not counted. It
skins with linear blend weights, so a crossing on SDEF-weighted triangles is
approximate. A model without an arm chain or without a body triangle to test
fails its run instead of reading as unpierced. It
does not judge legs. It does not judge clip-driven arms either: a crossing
while a clip drives an arm belongs to the clip, which the arm guard does not
steer. `--clearance` and the sweep therefore refuse a scenario in which a clip
claims an arm (`gesture-under-clip`).

```bash
pnpm qa:motion3d clearance --models /models --out .temp/qa/clearance-main
pnpm qa:motion3d clearance --list rigs.tsv --out .temp/qa/clearance-tip --compare .temp/qa/clearance-main/clearance.json --fail-above 0.05
```

`qa:motion3d clearance` runs `qa:motion3d run --clearance` for each scenario
(default `idle-drive,speak,walk`, 40 s scored after the scenario's warm-up,
seed 1) on every model, each in its own process, at most three at a time
(`--parallel`, default 3). `--models <dir>` takes every `.pmx` below a folder,
labelled by file stem; `--list <file>` takes one model path per line,
optionally followed by a tab and a label, with relative paths resolved against
the list and `#` lines skipped. A label names the run's folder, so it may not
contain a path separator. A repeated stem gets the first of `-2`, `-3` and so
on that no model has. `--solver secondary` runs every model on the secondary
solver instead of Bullet; the results file does not record the backend, so
name the `--out` directory after it. Each
run's directory goes to `<out>/runs/<label>--<scenario>` and its output to
`<out>/logs`. `<out>/clearance.json` (`motion3d-clearance` v1) holds the
commit, seed, length and scenarios, and one row per model and scenario with
the label, the run directory relative to the file, the run's exit code, the
model's hash, `noClearPoseTicks` (the summary's `collisions.count`) and the
`clearance` block; a row whose run ended without a measure has `clearance:
null`, and `error` names the missing part. The run's own output stays in its
log, so the file never holds a local path. The command prints one line per finished run and then the table; with `--compare
<clearance.json>` it also prints each rig's pierced share, upper-arm angle,
cloth reversals and ticks without a clear arm pose before and after, and names
rows found in one file only.

A run with ticks without a clear arm pose exits 1 on its own, as every
`qa:motion3d run` does; the sweep still measures it and reports the ticks in
its row and table, and they do not change the sweep's exit code. The exit code
is 0 when every run was measured, 1 when a run ended without a summary or,
with `--fail-above <share>`, when a rig's `idle-drive` pierced share exceeds
the share; 2 on invalid arguments, an existing `--out`, a missing model or an
unreadable `--compare` file, and 130 when interrupted. Each run costs about
1 GB and one core, and a 40 s run with its 10 s warm-up takes about a minute.

### Secondary motion

```bash
pnpm qa:motion3d run --model "/models/rig.pmx" --scenario settle --seconds 30 --out .temp/qa/settle-secondary --secondary
```

`--secondary` measures how hair, cloth and ornaments behave, whoever simulated
them, and adds a `secondary` block to `summary.json`. The module is
`src/t2-3d/secondary/`. Before the run it loads a second copy of the model and
reads the author's physics rig, groups and masks after the loader's arm
collision setup. During the run it reads every scored frame (60 Hz) through the
runner's read-only `onFrame` hook. It reads bones only, never the physics
runtime: each rigid body sits where its bone's skinning matrix puts the body's
bind transform. A simulated bone is a bone with a simulated body (PMX mode 1 or
2), and its first body in file order stands for it. A chain hangs from its
anchor, the nearest ancestor the skeleton places.

- `piercing`: a pair is a simulated bone's first body and a bone-following body
  with a volume and a non-zero mask that it may touch by groups and masks. The
  depth is how far the simulated body's centre is inside the collider's
  surface, and only the depth beyond the pair's allowance counts: the larger of
  its depth in the rest pose and its forced depth. A body the author drew inside
  a collider stays unpierced there. The forced depth is for a chain's first
  bone, whose head its parent places (a bone without a parent gets none): how
  deep the head is in the collider,
  where the parent's transform puts it on either backend, less the head's
  distance from the body's centre. A collider's depth falls no faster than a
  point moves, so no solver that keeps the head there can bring the centre out
  further; only depth past it is charged to the hair or cloth. A frame is
  pierced when any pair is deeper than 0.05 units. Two classes by anchor:
  `headHung` (the rig profile's head bone or below it) and `bodyHung`. Each
  reports `pairs`, `piercedFrames`, the `deepest` depth and its pair by body
  name, or `"no pair"` when the rig has no pair in the class.
- `layerCrossing`: joint groups are the sets of simulated bodies the author's
  joints connect; a joint to a bone-following body connects nothing. A pair is
  two first bodies from different groups that may touch by groups and masks.
  A pair crosses in a frame when its centres are closer than half the sum of
  their radii (a box's radius is its smallest half extent) and were not that
  close in the rest pose. It reports `pairs`, `crossedFrames`, and the
  `closest` pair in any frame as a share of its radii sum, or `"no pair"`.
- `limitExcess`: how far simulated bones turn past their author's limit. A
  bone's limit is the widest rotation limit on any axis of its hang joint, the
  joint the rig reader hangs it by: the first joint in file order between the
  bone's first body and a body on its skeleton parent, or any bone-following
  body when the parent has no simulated body. A locked joint's limit is 0; a
  bone with no hang joint or a free axis is left out. The turn is the angle by
  which the bone's rotation relative to its parent has left its bind value,
  twist included. It reports `bones`, the count of limited bones; `largest`,
  the largest turn past the limit in any frame, in degrees, and its bone; and
  `median`, the median over the bones of each bone's largest turn past its
  limit. The cutover gate reads the median; the largest is a reading only.
- `swingStep`: how far the same limited bones swing against their parent
  from one frame to the next. The swing is the turn of the bone's first body's
  Y axis, the axis authors lay along the bone, so a twist about the bone does
  not count. It reports `largest`, the largest swing between two frames in
  degrees and its bone, and `fastFrames`, the frames in which any of these
  bones swings more than 45 degrees since the frame before. A one-frame pop
  shows here where the median turn past the limit hides it. The cutover gate
  reads `fastFrames`; the largest is a reading only.
- `restJitter`, only in a run with a `hold` cue (`settle` and `jump`): the largest turn
  of any simulated bone between consecutive frames in the run's last quarter
  second, in degrees per frame, and the bone.
- `jumps`, only in a run with `hold-turn` cues (`jump`): per cue, its
  `degrees`, its scored `frame`, and two readings of the largest turn of any
  simulated bone between consecutive frames, in degrees per frame, with the
  bone: `spike`, over the first second from the turn, and `settled`, over the
  last 2 s before the next turn or the end of the run. A window starts on the
  frame the runner applies the cue. The cutover gate reads `settled`; the spike
  and the `jump` run's rest jitter are readings only.

`frames` is the count of measured frames, for gates in a share of the run's
frames. Under Bullet the block holds no bone stretch: Bullet has no segments to
stretch. A run without `--secondary` writes the same output as before, and
`--verify-determinism` replays without the measure. The rest pose is the bind
pose from the file, not a settled pose.

With `--verify-determinism`, a `--secondary` run also hashes every frame's
simulated bone rotations, warm-up included, in both runs, fails on a
mismatch, and writes the digest as `secondary.rotationSha256`. The trace holds
none of those bones, so its own hash cannot catch a difference there.

`--solver secondary` runs hair and cloth on the secondary solver instead of
Bullet (`--solver bullet`, the default and what the app runs). The pose stages
are the same, so the pose recording's rotation, translation and morph tracks
match a Bullet run of the same recipe; only its after-physics tracks may
differ. The model copies that `--clearance` and `--secondary` read before the
run get the same physics service. The run adds a `solver` block to
`summary.json`: the rig reader's
`report` (simulated bones, ignored joints by kind, dropped bodies, bones held
at their drawn rotation) and the service's own `updates` and `substeps`,
warm-up included. With `--verify-determinism` the replay compares the
simulated bone rotations by digest, with or without `--secondary`, and writes
it as `solver.rotationSha256`. With `--secondary` it also adds
`secondary.boneStretch`, the
largest share by which a bone's particle distance differs from its rest length
inside the solver after any scored frame. The trace's `detail` and the
summary's `provenance` hold `solver: "secondary"`; a Bullet run names no
solver, as before. `timing.stages["physics.update"]` times the skeleton read, the
solve and the writeback.

#### Gate sweep and the Bullet baseline

```bash
pnpm qa:motion3d secondary --list rigs.tsv --out .temp/qa/secondary-bullet
```

`qa:motion3d secondary` runs the gate runs of the secondary solver on every
model of a list (the `--list` format of [Arm clearance](#arm-clearance)):
`walk`, `idle-drive`, `speak`, `settle` and `jump`, each with seed 1, 30 s scored after
a 10 s warm-up and `--secondary`, each in its own process, at most two at a
time (`--parallel`, default 2). After those it runs `walk` three more times
without the measures, one at a time, for the cost. Every run simulates on the
backend that `--solver` names (default `bullet`). `<out>/secondary.json`
(`motion3d-secondary-sweep` v2) holds the commit, the solver, the backend that
`--backend` names (default: the `--solver` value; the flag only labels the
file), the system load before and after the cost runs, and per rig:

- per gate run: the exit code, the model's hash, the `secondary` block, and
  `performerSha256`, the digest of the pose recording's tracks that are read
  before physics: the mesh's own pose, every bone physics does not own on
  frame 0, the morph weights, and the rotation, translation and morph tracks.
  The `afterPhysics` tracks are left out, because they follow the run's own
  physics (`performerSha256` in `src/t2-3d/performer-digest.ts`);
- `cost`: the mean and the 95th percentile of the `physics.update` stage time
  of each cost run, and the median of the three;
- `report`: on the secondary solver, the rig reader's report from the first
  measured run (simulated bones, ignored joints by kind, dropped bodies, bones
  held at their drawn rotation); null on Bullet.

The file holds labels and numbers and no path; the runs and their logs stay
under `<out>`. The exit code is 1 when a run ended without a measure, a
`settle` run has no rest jitter, a `jump` run has no jumps, a cost run has no `physics.update` timing, or
a rig's four `walk` runs disagree on the performer digest, or, with
`--compare`, a gate line fails, and 2 on invalid arguments, an existing
`--out`, a missing model or a `--compare` file that is not a sweep.

`src/t2-3d/secondary/baseline.json` (`motion3d-secondary-baseline` v2) is the
baseline the secondary solver's gate compares against: `bullet` is the sweep
on the seven gate rigs of the secondary solver spec (Vivian, Chisa, Ellen,
Aemeath, Carlotta, Elysia and Aha, each its main model file without weapon or
prop files), and `upstreamSpringBone` the same sweep on upstream's spring bone
backend, for information only. The spring bone sweep is the v1 sweep of its
own, older commit, from before the performer moved; it was not rerun.
`src/t2-3d/secondary/baseline-clearance-seed-<n>.json` are the
`qa:motion3d clearance` sweeps of the same rigs on Bullet, one per seed, for
the gate's `--bullet-clearance`. Each names the commit and the seed it was
measured on. Only seed 1 is committed until the baselines are next
regenerated; the commands below write all three. The `baseline.json` sweep
must include the `jump` run: without it, every jump line fails as missing. The
committed one predates the `jump` run, so until it is measured again, compare
against a fresh Bullet sweep. To reproduce
them, with a list of the gate rigs labelled `vivian`, `chisa`, `ellen`,
`aemeath`, `carlotta`, `elysia` and `aha`:

```bash
for seed in 1 2 3; do
  pnpm qa:motion3d clearance --list rigs.tsv --out .temp/qa/clearance-bullet-$seed --seed $seed --parallel 2
done
pnpm qa:motion3d secondary --list rigs.tsv --out .temp/qa/secondary-bullet
```

The spring bone sweep runs in a worktree (`pnpm wt new <name>`) where the
pnpm catalog moves `@moeru/three-mmd` and `@moeru/three-mmd-physics-ammo` to
0.2.0-beta.4, qa-tools depends on `@moeru/three-mmd-physics-springbone`
0.2.0-beta.4, and `src/t2-3d/runner/loader.ts` calls
`mmd.setPhysics(MMDSpringBonePhysics)` in place of `initAmmo()` and
`MMDAmmoPhysics`. That change is never committed. There:

```bash
pnpm qa:motion3d secondary --list rigs.tsv --out .temp/qa/secondary-springbone --backend springbone
```

From the repository root, with `WORKTREE` set to the spring bone worktree, the
sweeps become the two committed files:

```bash
jq -n --slurpfile bullet .temp/qa/secondary-bullet/secondary.json --slurpfile spring "$WORKTREE/.temp/qa/secondary-springbone/secondary.json" \
  '{kind: "motion3d-secondary-baseline", version: 2, bullet: $bullet[0], upstreamSpringBone: ($spring[0] + {information: true})}' \
  > packages/qa-tools/src/t2-3d/secondary/baseline.json
for seed in 1 2 3; do
  cp .temp/qa/clearance-bullet-$seed/clearance.json packages/qa-tools/src/t2-3d/secondary/baseline-clearance-seed-$seed.json
done
```

The cost figures in the baseline are a record, not the gate's numbers: the
gate measures Bullet and the solver back to back on one quiet machine and
compares those.

#### The cutover gate

```bash
pnpm qa:motion3d secondary --list rigs.tsv --out .temp/qa/secondary-bullet
pnpm qa:motion3d secondary --list rigs.tsv --out .temp/qa/secondary-solver --solver secondary --compare .temp/qa/secondary-bullet/secondary.json
for seed in 1 2 3; do
  pnpm qa:motion3d clearance --list rigs.tsv --out .temp/qa/clearance-bullet-$seed --seed $seed --parallel 2
  pnpm qa:motion3d clearance --list rigs.tsv --out .temp/qa/clearance-solver-$seed --seed $seed --parallel 2 --solver secondary
done
pnpm qa:motion3d secondary-gate --solver .temp/qa/secondary-solver/secondary.json --bullet .temp/qa/secondary-bullet/secondary.json \
  --clearance .temp/qa/clearance-solver-1/clearance.json --clearance .temp/qa/clearance-solver-2/clearance.json --clearance .temp/qa/clearance-solver-3/clearance.json \
  --bullet-clearance .temp/qa/clearance-bullet-1/clearance.json --bullet-clearance .temp/qa/clearance-bullet-2/clearance.json --bullet-clearance .temp/qa/clearance-bullet-3/clearance.json
```

The cutover gate of the secondary solver spec compares a solver sweep with a
Bullet sweep. `--compare` on `qa:motion3d secondary` judges a sweep as soon
as it ends; `qa:motion3d secondary-gate` judges two finished sweeps, and with
the `qa:motion3d clearance` sweeps of each seed adds the arm clearance line. A Bullet
file may be a sweep or the baseline file, whose `bullet` sweep it reads.
Compare against a Bullet sweep of the same performer: a change to the walk on
`main` moves Bullet's numbers, and the performer digest line fails.

It prints one line per rig, run and measure with the solver's value, Bullet's,
the limit and the verdict, then the rig reader's report of each rig. First,
the solver sweep must have run on the secondary solver and the Bullet sweep
on Bullet with the `bullet` label, both on the same clean commit with the same
seed and lengths, and the two must hold the same rigs; a baseline file's sweep
is from an older commit, so its commit line fails. Per gate run:

- the model hash and the performer digest equal Bullet's;
- piercing, per class: pierced frames at most Bullet's plus 1% of the run's
  frames, the deepest depth at most Bullet's plus 0.05 units, and "no pair"
  only where Bullet has none either;
- layer crossing frames at most Bullet's plus 1% of the run's frames;
- the median turn past the author's limit (`limitExcess.median`) at most
  Bullet's plus 1 degree; the largest is a reading only, because one-frame
  pushes and Bullet's twist make it noisy;
- fast swing frames (`swingStep.fastFrames`) at most Bullet's plus 1% of the
  run's frames;
- in `settle`, rest jitter not above Bullet's and under 0.1 degrees a frame;
- in `jump`, per turn, the settled reading (`jumps[].settled`) under 1 degree
  a frame and not above Bullet's. The 1 degree limit alone says hair and cloth
  came to rest after a one-frame jump, whatever Bullet does, so it still means
  something against an old baseline. Both sweeps must hold every turn of the
  scenario at the same frames. The
  `jump` run is judged by these lines and the model hash and performer digest
  only: its spikes are readings, and the other lines do not apply to it;
- bone stretch under 5%.

Per rig, the median `physics.update` mean and 95th percentile of the `walk`
cost runs are both below Bullet's. The arm clearance line reads seeds 1, 2
and 3: `--clearance` and `--bullet-clearance` are each given once per seed,
and each side must hold exactly those three seeds, in any order. Per rig and clearance scenario, the solver's
pierced share over the three seeds' runs together (pierced samples over all
samples) is at most Bullet's over the same seeds plus 0.01. Each seed's share
is printed beside it as a reading. On one seed the share moves by several
points with the trajectory for the same solver, so one seed passes or fails
by chance. A run or measure missing on either side fails its line, and so
does a rig of the solver sweep that no clearance file ran in `idle-drive`,
`speak` or `walk`.
`clearance.json` names the solver and seed it ran on, and the arm clearance
line needs secondary sweeps against Bullet ones.
`qa:motion3d clearance --solver secondary --compare` applies the
same 0.01 line to its one sweep against the one it compares with, with no
seed check, and exits 1 when it fails. The exit code is 0 when every line passes, 1 when one fails, and 2
on invalid arguments or a file that is not a sweep.

### Secondary report

```bash
pnpm qa:motion3d run --model "/models/rig.pmx" --scenario idle-drive --seconds 40 --solver secondary --secondary-report --baseline d1483838d --verify-determinism --out .temp/qa/idle-report
```

`--secondary-report` writes `secondary-report.json` (`motion3d-secondary-report` v4, `Motion3dSecondaryReport` in
`src/t2-3d/contact/report.ts`) beside `summary.json`. `armGarment` measures where the arm centrelines cross her body and
clothing, by side, segment and garment, so a reviewer can replay the moment a forearm or a hand enters a coat when every
simulated body centre is clear. `surface`, added in version 2, measures where the deformed surfaces themselves cross:
the arm and hand surface against clothing and the body, garments against the torso, hips and legs, hair against the head,
shoulders and torso, and garment layers against each other. `movement`, added in version 3, measures how hair and
cloth move (see [Movement](#movement)). The modules are `src/t2-3d/contact/` and `src/t2-3d/movement/`.

It uses the clearance measure's triangles and crossing test (see [Arm clearance](#arm-clearance)): the same triangles
under test, the same exclusion of what the arm wears (its sleeve and cuff), and the same three centreline segments per
arm. It reads every scored frame (60 Hz) through the read-only `onFrame` hook: the final bone transforms after the
pipeline step, physics-owned and after-physics bones included, skinned with linear blend weights into buffers the
measure owns. A triangle belongs to a garment of the body model (`BodyGarment`, the one the run's body built) when that
garment's bones carry two of its corners; it is named `garment-<index>`, and a crossed triangle off every garment is
named by its clearance class. Crossings of the head and hair are left out, and no garment claims a head or hair
triangle.

- `recipe`: scenario and its version, seed, scored seconds, warm-up, rate, the solver (always named, Bullet included),
  the recipe's other knobs, the input `timeline` (each cue the run applied, with the run frame it was applied on) and the
  `discontinuities` in it (one-frame turns of the held skeleton). Every update advances 1/60 s.
- `revision`: `harness`, the checkout that ran and measured, and `baseline`. `--baseline <revision>` claims that the
  run's runtime is that commit's: the run is refused with exit 2 when any file outside `packages/qa-tools`,
  `packages/lab-tools` and `apps/motion-review` (research and the review site, which a run never loads), `docs` and
  Markdown differs between that commit and the working tree, untracked files included, so a stored report always holds
  an empty `runtimeDiff`.
- `rig`: the model's hash and its bone and vertex counts.
- `observations`: what the pose recording (`pose.json`) and the deformed reading observe, the stages the runner omits
  (`omitted`, surface morphs included), the tested vertices the model skins with SDEF, and `morphs`: the vertex morphs
  that move a triangle tested below the neck and those that move a crossed triangle. The run drives no morph, so a
  crossing on a triangle in `movingCrossed` needs a check in the app with that morph active.
- `digests`, warm-up included: the trace's rotation, root and channel blocks, the performer digest
  (`src/t2-3d/performer-digest.ts`), the pose recording's two files and every frame's simulated bone rotations.
- `equivalence.checked`: with `--verify-determinism`, the replay without any measure also records its pose and must give
  the same four digests; a mismatch fails the run with exit 1. Without the flag, `checked` is false.
- `armGarment.status`: `crossed`, `clean` or `missing`. `missing` lists its reasons: no body model, no garment triangle
  under test, an arm without an elbow and a wrist, no body triangle to test, fewer measured frames than scored ones, or a
  non-finite bone matrix. A clean reading is only one with no reason. When the clearance analysis refuses the model
  (no arm on either side, or no body triangle left after the structural crossings), the run still records the scenario
  and its digests, writes the report with `contact`, `sdefVertices` and `morphs` null and both arms or
  `no-body-triangle` missing, and then exits 1, as `--clearance` refuses such a model. `garments` describes each garment: its anchor, bone count, whether the
  body model found a resting arm inside it (`pinched`), how many of its bones may collide with an arm body, and its
  tested triangles and main materials.
- `armGarment.contact`: per side, segment and piece, the crossed frames and their share, the first crossed moment, the
  deepest crossing (the share of the arm beyond it, as the clearance measure's depth) and its time, every uninterrupted
  interval with its peak depth, the longest one, and every crossed triangle with its own intervals. `longest` names the longest
  interval of any case for a replay. Times are scored seconds; add the warm-up for the trace's motion time.
  `crossedTriangles` lists every crossed triangle, and `clearance` is the clearance summary of the same frames at 60 Hz.

- `surface`: crossings of the deformed surfaces (`SurfaceContactMeasure` in `src/t2-3d/contact/surface-contact.ts`).
  Every triangle of the mesh belongs to the part that two of its corners' dominant bones belong to
  (`surface-parts.ts`): each arm's upper arm, forearm (with the sleeve it wears) and hand, each shoulder and leg (with
  deform bones such as `左足D` that copy the leg's rotation in full), the
  torso, the hips, the head and neck, `hair` (simulated surface on the head, or a garment of the body model hung from
  the head or neck), each other garment of the body model (`garment-<index>`) and loose simulated cloth
  (`cloth-upper`, `cloth-lower`). `untested` counts triangles outside every part and triangles whose three corners lie
  in three parts. Five checks test pairs of parts: `arm-clothing` (upper arm, forearm and hand against garments and
  loose cloth), `arm-body` (forearm and hand against the torso, hips and legs), `garment-body`, `hair-head` (hair
  against the head and neck, shoulders and torso) and `garment-layers` (each garment or loose cloth part against each
  other one). Within each body region, loose panels form separate parts unless joints between simulated bodies or
  skin weights on the same triangle connect them. A shared rigid anchor alone leaves them separate. The part name
  ends in the lowest bone index of the connected set. Layer pairs keep the same order across frames even when the
  crossing moves to a different triangle. Layers joined into one part remain indistinguishable.
  A check is `absent` when the model has no part
  of a kind it needs; `triangles` shows the counts behind that. An absent check is not a missing measurement: `missing`
  lists `frames-short`, `non-finite-pose`, `no-rest-pose` or `non-finite-rest-pose` (a rest frame left out), and any
  reason makes `status` missing; otherwise `status` is `crossed` with any case, a deeper-than-rest one included, else
  `clean`.
  - A crossing is two triangles that each reach to both sides of the other's plane and whose slices along the planes'
    common line overlap by more than a point, on every scored frame; triangles that only touch, or meet in one point,
    do not cross. Triangles that share a corner or a corner's bind
    position never count, and an arm never crosses clothing it wears by the clearance analysis's rule (`armsWearing`,
    side by side; `worn` counts the triangles near the arm, skin included, but skin is never exempt). Its depth is the shortest move along either triangle's normal
    that takes the other triangle to one side of its plane, in model units (`units`: about 8 cm to the unit).
  - Authored overlap is read from the settled rest pose: the bind pose with hair and cloth settled for 3 s on the
    model's own copy, read at six frames as the clearance analysis settles (`rest`). A pair that crossed there, or with
    a triangle that crossed the other part there, so a resting surface may slide, counts as `deeper-than-rest` only
    while it crosses deeper than its rest depth, with the depth beyond rest; otherwise its frame counts as `spared`.
    Every other crossing is a `crossing` case.
  - Each case names the check, both parts and their sides, its frames and share, the frames a clip owned the arm
    (`clipFrames`), the deepest crossing and when, every uninterrupted interval with its peak depth, and the 40 most
    crossed triangles of each part (indices into the model's triangle list) with their totals and `affected`, the
    largest share of each part's triangles crossed in one frame. Times are scored seconds.
  - Each interval's `onset` holds the deepest crossing of its first frame: the triangles, the point and its cause with
    the evidence behind it, from the secondary solver's own collision tables (`readMMDSecondaryRig`) and the posed
    skeleton (`surface-cause.ts`): `pose` (both surfaces follow bones), `authored-overlap`, `no-collider`, `no-sample`,
    `disabled-pair` (no sample of the cloth may touch the part's bodies), `collider-gap` (the crossing lies outside
    every eligible body, with the gap), `between-samples` (inside eligible bodies that no eligible sample touches),
    `between-updates` (an eligible sample, or for two cloths an eligible pair of samples, clear at both frames met on
    its interpolated path, a possibly missed impact) or `uncertain`, with the reason,
    such as a contact that is active while the surfaces still cross. Samples are placed where the written bones put
    them; the solver's own particles are not read. Under Bullet, `causes` is `untraced` and every crossing that
    involves cloth is uncertain. Uncertain intervals are the ones to check on the textured model.
  - `clip` lists the scored frames in which a clip owned an arm with any weight, from the run's own per-frame `owned`
    rows, so `gesture-under-clip` reads clip-driven arms apart from the procedural ones.
  - `centreline` gives, per `arm-clothing` crossing case of a garment, the frames in which the arm's centreline did not
    cross that garment: the crossings only the surface finds. It is null when `armGarment` has no reading, and leaves
    out loose cloth, which the centreline measure names by clearance class.

  The surface reading is skeletal: linear blend skinning without surface morphs, like `armGarment`. `sdefVertices`
  counts the tested vertices the model skins with SDEF, whose crossings are approximate. The full mesh
  analysis runs only in this harness and adds about 50 ms per frame on Chisa (about 100,000 triangles).

#### Movement

Version 3 adds `movement` (module `src/t2-3d/movement/`): how hair and cloth move, so a reviewer can find the frame a
braid flips across the screen after a turn, a skirt that collapses, or a chain that stops responding. It reads every
scored frame through the same read-only hook from its own copy of the model and skins, with linear blend weights, every
vertex whose heaviest bone is a simulated bone the rig reader swings. A vertex or bone is `hair` when its chain's anchor
(the nearest ancestor the skeleton places) is the rig profile's head bone or hangs below it, and `cloth` otherwise.
Travel is in bind heights (the mesh's height at the bind pose) per second; times are scored frames and seconds. The
last warm-up frame gives the step into scored frame 0, which a run without warm-up does not have.

```bash
pnpm qa:motion3d run --model "/models/rig.pmx" --scenario jump --seconds 30 --solver secondary --secondary-report --baseline d1483838d --verify-determinism --track-bone 左袖_1_4 --out .temp/qa/jump-report
```

- `run` and each window per part: the peak and the 99th percentile of vertex travel between two frames, relative to
  each vertex's anchor (what the chain does on its own), to the root bone and in world space (what a camera sees). The
  anchor peak names its vertex and the vertex's world position on that frame, for a textured replay of the moment. The
  window's largest single-bone swing is the turn of a bone's first body's Y axis against its parent between two frames,
  as `swingStep` reads it, so a twist about the bone does not count.
- `turns`: each one-frame turn of the held skeleton (`hold-turn`, the `jump` scenario's 5° and 25° steps, with no reset
  and no retiming), split into `turnFrame` (the step into the turn's frame), `firstSecond` (the 60 frames after it),
  `final` (the last two seconds of the hold) and `settle`: the time from the turn until the anchor-relative peak stays
  at or under 2 % of the hold's largest peak (`SETTLE_SHARE`, a 2 % settling time), null when it never does.
- `follow` per part, over the run, from each chain tip (the lowest swung bone of a chain that is the heaviest bone of a
  measured vertex, read at its body's centre, so a helper such as a weight bone that no vertex follows is no tip): `lag`, how far a tip sits from its drawn place against its anchor in bind heights; `rebound`, reversals of a
  tip's step against its anchor per tip and second and the distance between two reversals; and `frozen`, episodes of
  half a second or more in which a tip stands still against its anchor (under 1e-4 bind heights per second) while the
  anchor moves (its joint over 1e-3 bind heights or 0.05° per second). `frozen` leaves out the tips in `locked`: the
  tips of chains whose every hang joint, from the tip up to its anchor, allows no turn on any axis. The author locked
  such a chain to move with its anchor, so it stands still against it by design; whether it looks stiff is for review.
- `flips` per part: every run of frames in which one bone swings more than `FAST_SWING_DEG` (45°) between two frames,
  with the worst ten and their intervals.
- `skirt`: the width along X, in the lower body's frame, of cloth vertices below the lower body bone at the bind pose
  whose anchor is on the trunk, as a share of that width at the bind pose: median, 5th percentile, minimum and maximum
  with their frames.
- `limits`: for each bone `--track-bone` names (repeatable) and the ten limited bones with the largest turn past their
  limit and the largest swing: the hang joint's limit, the median over scored frames and the largest turn past it
  (within the limit counts 0), the longest run of frames past it, and the largest swing, each with its frame. A tracked
  name that is no bone of the rig, or no limited one, is listed in `missing`.

`status` is `missing`, with its reasons, when no vertex is simulated, a part has swung bones but no measured vertex
(`no-vertex:<part>`; that part's travel reads null and its swing still reads), a scored frame went unmeasured or a
pose was not finite. These are readings: the report sets no limit, and the levels above only define an episode.

`--inject-fault flip:<bone>@<seconds>` or `freeze:<bone>@<from>-<to>` (repeatable, scored seconds) writes a fault into
the movement measure's own copy of the pose, never into the run: a flip turns the bone and every bone under it 120°
through its head for one frame, about an axis square to the bone's posed body axis, so the turn is a swing; a freeze
holds them against the bone's parent from `from` until before `to`. The run refuses a bone the rig reader does not
swing, a flip without a scored frame on each side, a freeze outside the scored frames or no longer than a frozen
episode, and a freeze of a bone with no chain tip the measure reads at or under it. The report lists the faults in `movement.faults`, so it is a detector check and says nothing about the
motion, and `reading.faults` holds, for each, every flip or frozen episode at or under the faulted bone that touches
it, apart from the worst-first lists. With `--verify-determinism` its digests equal those of the same run without the
fault.

`--secondary-fault flip:<bone>@<seconds>;freeze:<bone>@<from>-<to>` (one value, faults separated by `;`, scored
seconds, the same bones and turns as `--inject-fault`) writes the faults into the run's own skeleton after physics, so
the hair or cloth really flips or freezes: the report measures it as it measures any run, and a `capture` of the run
records it for a textured replay. The faults are a recipe knob, recorded in the trace and in the report's
`recipe.knobs.secondaryFault`; the next frame's physics overwrites a flip. Use it for visible fault evidence, and
`--inject-fault` for a detector check that leaves the run unchanged.

A run that takes the report also takes the simulated rotation digest; the trace, the pose recording and the summary
are those of a run without it. `--clearance` refuses a scenario in which a clip claims an arm; the report does not.

### Secondary motion at other rates

```bash
pnpm qa:motion3d secondary-replay --list rigs.tsv --out .temp/qa/secondary-replay
pnpm qa:motion3d secondary-replay --model "/models/rig.pmx" --label rig --out .temp/qa/secondary-replay-rig --recipes none,stall-live --rates 30,60
pnpm qa:motion3d secondary-replay --model "/models/rig.pmx" --recording .temp/qa/run --out .temp/qa/secondary-replay-scored --span scored --mesh
```

`--span scored` replays the recording's whole scored span with recipe `none` instead of the event window, with the
recovery clock at the start of the scored span: each rate updates on its own grid, plus an update of its own at every
recording step between them. `--mesh` also reads the skinned mesh of each primary replay on every update, with the
measures of the [secondary report](#secondary-report): the surface contact cases and the movement reading's travel,
swing, lag and skirt width. It writes `replays/<recipe>-<rate>.mesh.json` and adds `mesh.cases` to the report: per
case, the measures' cost, the native peaks from the recovery clock on (travel, the one-update move `step`, swing,
crossing depth, updates with a crossing, non-finite updates), and, against the 60 Hz replay, the largest and mean
anchor-relative vertex distance per part, lag, skirt width and crossing-case differences at the common samples. `step`
is the speed times the update's interval: over an instantaneous step a finer rate reads a higher speed for a like
move, so a speed ratio alone does not show a larger jump. Crossing-case differences are also counted at the depth
floors 0, 0.02, 0.05 and 0.1 model units (`contactMismatchByFloor`); floor 0 is the raw count. A common sample in a
stall's or a pause's gap counts as a `gap`; a sample both sides updated at without a reading counts as `missing`.

`--capture`, with `--span scored` and `--recording`, also writes each primary replay to
`captures/<recipe>-<rate>/` as a pose recording and a simulated capture at the replay's own rate, frame `n` at
`n / rate`. `pnpm -F @proj-airi/motion-review replay` plays them on the textured model, so a 30 or 144 Hz replay is
seen as the solver ran it, not as a 60 Hz run. An update that a recording step adds between two of the rate's own is
played and not shown. The files name the replaying checkout and the recorded run's scenario, lengths and knobs.

The module is `src/t2-3d/secondary-replay/`. For each model it first runs the
`walk` scenario with `--solver secondary`, seed 1, 10 s of warm-up and 10 scored
seconds, on the runner's unchanged 60 Hz clock, and keeps its
[pose recording](#pose-recording): the pose after grants and IK and before
physics. With `--model` and `--recording <run dir>` it reads a
`qa:motion3d run` directory's recording instead; it must be 60 Hz, and a
replay that asks for a time outside it stops with an error rather than holding
the last frame. The report's `input` is read from the recording's header. It then replays that one
recording for each recipe at each rate, twice, on a freshly loaded copy of the
model, through the app's `MMDFramePipeline` and the secondary solver's physics
service. A pose stage sets the recording at the replay's clock, which advances
by the delta the pipeline hands its stages, as clip playback does. Grants and
IK stay off, because the recording holds their result. Between updates,
translations, the root's position and morph weights interpolate linearly and
rotations along the shortest arc. A frame that begins with a step, such as a
`hold-turn` cue's turn, is held until its own time; a step that falls between a
rate's updates before the event gets an update of its own, so every rate shows
it at the same instant. A step that any other ordinary update would span, on the
recording times the recipe shows after its event on the pose or the root
clock, is refused. The `walk` has no
steps. The pipeline caps and
delivers the physics delta and runs any reset exactly as in the app. A
read-only probe in front of the service records the delta it received, each
reset and the transforms it read.

Every recipe's event comes at scored second 2, and 5 s of playback follow the
start of the recovery clock:

| Recipe | Event | Recovery clock starts |
| --- | --- | --- |
| `none` | none | at scored second 2 |
| `stall-live` | one 100 ms frame interval; the pose plays on by the pipeline's 50 ms cap and the service gets what the pipeline delivers | at the end of the stall |
| `stall-direct` | one 100 ms frame whose pose advances 100 ms and whose service delta is 100 ms, past the pipeline's caps | at the end of the stall |
| `pause` | playback to the first common sample after scored second 2, no update for 1 s, then one ordinary interval that shows that sample at every rate | at the resume |
| `seek-forward`, `seek-backward` | pose and root jump 1 s; the scene's reset request | at the event |
| `cut` | the pose jumps 0.5 s while the root stays; the reset request | at the event |
| `wrap` | a trackless looping action on the mixer wraps, the pose returns to scored second 0, and the pipeline resets on the mixer's loop event | at the event |
| `teleport` | the root moves one bind height along the ground line; the reset request, as the app's teleport does today | at the event |
| `carry-teleport` | `teleport`, after a frame half a substep late, so the solver carries time into it; the next update lasts a probe interval whose substeps differ for a kept and a cleared carry, with today's physics cap and without it, and the one after returns to the grid | at the event |
| `teleport-no-reset` | `teleport` without the reset: an injected fault, so the solver sweeps across the jump | at the event |

`<out>/<label>/recording/` holds the recording. `<out>/<label>/replays/` holds
per recipe and rate `<recipe>-<rate>.json`, with the update sequence (elapsed
time, frame interval, playback advance, recording times of pose and root,
teleport offset, event, delta received, reset, substeps, the carry and cap as
the solver counts them, and per-update deflection and speed), the service's
inputs on the event's update, at the start of the recovery clock and on the
stall's first endpoint, and two float32 files over every update from 1 s before
the first common sample: `<recipe>-<rate>.bin`, the anchor-relative position of
every simulated point (the end of each simulated bone), and
`<recipe>-<rate>.rotations.bin`, the local rotation of every bone the JSON's
`simulatedBones` names. Applying the recording at an update's pose and root
times and teleport offset, then those rotations, gives back that update's final
skeleton. Deflection is the largest distance of
a simulated point from its drawn place relative to its anchor and speed its
largest anchor-relative speed, in bind heights and bind heights per second.

`<out>/<label>/report.json` (`motion3d-secondary-replay` v2, with `span` and `mesh`) holds per case:
whether the rerun repeated the update sequence and every simulated bone's
rotations; the service's inputs against the destination worked out on another
copy of the model independently of the replay's clock; the peaks of speed and
deflection at native update times; and, against the 60 Hz replay of the same
recipe, the largest and mean difference of the anchor-relative positions at
common samples every sixth of a second, from 1 s before the recovery clock to
5 s after it. Samples before the recovery clock count back from scored
second 2 on the regular grid, so a stall's or a pause's gap or the late frame
before `carry-teleport` is left out. It also
holds `fidelity60`, the largest turn between the 60 Hz `none` replay's
simulated bones and the recorded run's, and `pathGap`: how far the input path a
finer rate sees between updates lies from the path the coarser rate's solver
interpolates between its updates. Equal inputs at the common samples do not make
the paths between them equal. The path is measured on what the solver reads and interpolates as it does: each
particle's base, sphere centre and capsule end along straight chords, and each
box's centre along a chord with its orientation along the shortest arc.
`pathGap` is an input diagnostic. It shows how far sampling alone moves the
solver's input between rates; it gives no bound on how the solver responds, so
it cannot split an output difference into sampling and solver shares.

`atEvent.jump` is the largest distance a simulated point moved relative to its
anchor on the event's update, in bind heights, as a diagnostic. Each teleport
recipe is also replayed once more with the same plan and no teleport. The
solver's forces do not depend on where the body stands, so a rigid relocation
leaves every anchor-relative position as that replay has it. `relocation` holds
the largest difference from it on the event's update, the next one, and through
the recovery.

`behaviour` lists what each event does against what #331 asks: for a stall, a
service delta equal to the pose's advance, eight substeps and an empty carry; no catch-up after a stall or a pause, a reset
on the destination for a seek, cut or wrap, and a rigid relocation that keeps
the carry for a teleport. `rigid-relocation` passes when no reset ran and the
output on the event's update and the next matches the replay without the
teleport to within `RELOCATION_TOLERANCE`, an equality tolerance for float
rounding. `teleport-no-reset` must fail that check (`sweep-detected`), which
shows the check can see a sweep. The solver does not expose its carry, so the
carry columns are what its carry rule expects from the deltas and resets
observed, and they hold while the observed substeps match: `carryBreak` names
the first update where they do not. `carry-kept` passes only when the observed
substeps follow the kept carry and some update takes a count a cleared carry
would not. A failing check is a finding, not a failure of the command. The exit code is 1 when a replay did not repeat itself, read inputs
away from its destination, left the carry rule outside a teleport, did not see
the injected sweep, or a model failed, and 2 on invalid arguments. The model filename without its extension supplies the default label. Labels accept Unicode letters, numbers, spaces, dots, hyphens and underscores. A label cannot start with a dot or space or equal the summary filename `secondary-replay.json` (case insensitive).

### Secondary motion baseline

```bash
pnpm qa:motion3d secondary-baseline run --list rigs.tsv --out .temp/qa/secondary-baseline --parallel 3
pnpm qa:motion3d secondary-baseline judge .temp/qa/secondary-baseline
```

The #337 baseline: every case of the matrix in `src/t2-3d/secondary-baseline/matrix.ts` on the seven rigs, judged
against the limits in `limits.ts`. Run it from a clean commit whose runtime equals `d1483838d`: each native run takes
`--baseline d1483838d`, which refuses a runtime difference, and `run` refuses one before it queues a case. `run` writes `plan.json` (harness commit, rig digests,
cases) and refuses another plan in the same directory. Then it runs three stages, each case a child
`qa:motion3d` process with its own `log.txt` and `case.json` (exit code, arguments without the model path, times):

- `native/<case>/run/`: `qa:motion3d run` with the secondary solver, `--secondary-report`, `--verify-determinism`
  and the tracked bones. Run `idle-drive`, `speak`, `walk`, `settle`, `jump` and `gesture-under-clip` for 30 s, seeds 1 to 3 of `idle-drive`,
  `speak` and `walk` for 40 s, and seeds 4 to 6 of `idle-drive` on the coat rig.
- `rates/<case>/`: `secondary-replay --span scored --mesh` of the case's recording at 30, 60 and 144 Hz.
- `transitions/<rig>/`: `secondary-replay --mesh`, every recipe at every rate, on the rig's `walk` recording.

The seven rigs give 108 native runs, 108 rate replays and seven transition sets. The clip fixture must record
both right-arm claims. The judge checks each span against the ownership recorded in the native summary.

For a solver change, use `run --candidate` in a separate output directory. This pins the runtime to the clean
checkout's full commit. Judge it with `--limits` and `--reference` from the approved baseline. The reference must
use `d1483838d`. Each side hashes the pre-physics pose tracks again from the saved recording. The judge refuses a
missing or changed input in any case. Evaluate retimed motion separately.

A rerun skips cases with a `case.json`; `--retry-failed` moves a failed attempt aside and runs it again. `judge`
writes `judgement.json` and `judgement.md`: each check of each case on its own, then each check's pooled share. A
pooled share never clears a failing case. A missing or broken reading fails like a limit. A check the rig has no part
for is `inapplicable`, with its geometry as evidence. A limit never moves to clear a result.

`judge` refuses a `plan.json` that is not the full matrix of its rigs, and a rig of the seven the plan left out is
missing. A replay counts only when it read its own native case: the plan's model digest, the case's scenario, seed and
lengths at 60 Hz, a recording the plan's harness wrote clean, and the performer digest of the native run's
`pose.json`, and the replay itself must have run at the plan's harness, clean. Its report must hold each expected
recipe at 30, 60 and 144 Hz exactly once (`none` for `rates`, every recipe for `transitions`), each with every update
its plan makes from zero on and a finite pose, and each comparison a row at every one of the plan's common sample
times, each compared with every measurement. Every common sample lands on an update at each rate, so a row in a gap is
broken too. Anything else reads as missing.

Agreement with 60 Hz is judged from the report's saved per-sample rows from zero on: the scored start for `rates`, the
event for `transitions`. The lead second before zero stays in the report and in a `lead` reading, apart from the
verdicts. The one-update move `step` at another rate against 60 Hz is judged by how far it lies outside the band a
correct solver spans: 1 for an instantaneous jump, which moves alike at every rate, to 60 / rate for smooth motion,
which moves in proportion to the update interval. The speed peak's excess is the same number, since the move is the
speed times the interval, so its raw ratio is kept as a `peak` reading.

The milestone passes only when nothing fails or is missing, the limits' `status` is `approved` with an approval that
names who, when and an https link to the decision, and every inapplicable check has an `exemptions` entry for its rig
that names the check (`contact:hair-head`) or its family (`skirt-width`) with a reason. Until then every verdict is
diagnostic, and `--limits` refuses a file that breaks these rules.

Two kinds of limit apply together. The quality limits judge every reading against one bar for all rigs. With
`judge <dir> --limits <approved limits.json> --reference <baseline judgement.json>`, each `regress:<check>` compares
a check with its baseline. Both sides must use the same limits, exemptions and approval record. The judge compares
the full contents of the limits file, including the version. It checks every measurement on either side,
so a check only one side has, a check one side could not read, and a change between applicable and inapplicable are
missing. A number may be worse than its baseline by the limits' `regression` tolerance for its check family: higher
for most checks, lower for `skirt` and for the injected no-reset sweep, which must keep tripping its limit. A check
without a number (determinism, behaviour, integrity, a hold that never settles) regresses when its status gets worse.
Regression protection never clears a quality limit: a defect the baseline had still fails it. `locked:<part>` lists
the chains the author locked to their anchor, which `frozen` leaves out, as a reading.

#### Proposed limits, version 1

`SECONDARY_LIMITS` in `limits.ts` is version 1 with `status: 'proposed'`: no owner has approved it, so every
judgement under it is diagnostic. Each limit says what a viewer would call a fault, not where the current solver
lands; many baseline cases fail it, and those failures are the work the solver tuning starts from. Units: model units
are MMD units (about 8 cm); bind heights (BH) are the rig's bind-pose height, so readings compare across rigs.

| Check | Limit | Unit | Why |
| --- | --- | --- | --- |
| `contact:<check>` | 0.05 | model units | About 4 mm: a crossing deeper than that shows as a hand or a layer inside another surface at normal viewing size. An arm never counts against what it wears, and overlap the rig has at rest counts only beyond its rest depth. |
| `flips:<part>` | 0 | one-frame swings past 45° | A single-frame swing of that size reads as a pop. |
| `travel:<part>` | 8 | BH/s | Faster than a whip-like follow-through of the body's own motion; in `jump` runs judged in each turn's first second. |
| `frozen:<part>` | 0 | episodes | A tip that stops following its anchor reads as a stuck garment. Authored locked chains are left out. |
| `skirt` | 0.5 | share of bind width | A skirt narrower than half its width has collapsed onto the legs. |
| `settle:<part>` | 2.5 | s | After a turn, hair and cloth come to rest within the hold. |
| `shake:<part>` | 0.05 | BH/s | Motion in the last two seconds of a hold reads as shaking. |
| `rest-jitter` | 0.5 | degrees per frame | A still pose has no visible bone jitter. |
| rates `positions:<part>` | 0.1 | BH | The same instant at another rate shows hair and cloth in another place. |
| rates `positions-mean:<part>` | 0.01 | BH | The whole outfit drifts at another rate. |
| rates `lag:<part>` | 0.05 | BH | Tips trail by a different amount, so the outfit feels heavier or lighter. |
| rates `skirt-width` | 0.1 | share of bind width | The skirt opens differently. |
| rates `contact-state` | 0.25 at floor 0 | share of samples | A quarter of the instants cross differently from 60 Hz. The counts at the floors 0.02, 0.05 and 0.1 stay in the note; no depth filter is proposed. |
| rates `step:<part>` | 2 | factor beyond the solver band | A one-update move twice past what an instantaneous jump or smooth motion gives at that rate is a rate-dependent pop. |
| transitions `recovery`, `recovery-step` | 2 | factor of the `none` replay | After a stall, pause, seek, cut, wrap or teleport, hair and cloth move no more than twice as hard as without the event. |

The `teleport-no-reset` replay deliberately sweeps across a teleport. It must trigger the sweep detector and reach
at least 2× the ordinary peak speed and step for both hair and cloth. The judge reports its cross-rate differences
for inspection. It still requires complete samples, finite poses and deterministic repeats. Both real teleport
recipes must meet the ordinary rate and recovery limits.

For each case, the allowed regression is the absolute value of its baseline reading times the percentage below,
plus the fixed allowance in that reading's units. The candidate must also satisfy the quality limit. The judge
treats a smaller skirt width or weaker injected sweep as worse. Integrity, determinism and behaviour checks must
pass independently.

| Check | Relative allowance | Fixed allowance |
| --- | --- | --- |
| Contact depth | 10% | 0.01 model units |
| Flips and frozen episodes | 0% | 0 |
| Travel | 10% | 0.1 BH/s |
| Minimum skirt width | 5% | 0 |
| Settle time | 10% | 0.1 s |
| Shake | 10% | 0.005 BH/s |
| Rest jitter | 10% | 0.01° per frame |
| Maximum position difference | 10% | 0.01 BH |
| Mean position difference | 10% | 0.001 BH |
| Tip lag difference | 10% | 0.005 BH |
| Skirt width difference | 10% | 0.01 of bind width |
| Contact disagreement | 10% | 0.02 of samples |
| Step excess, recovery speed and recovery step | 10% | 0.1 in the ratio |

### Trace format

The shared type and codec are exported from
`@proj-airi/motion-driver-humanoid/motion-trace`. A capture is one `trace.json`,
written as `JSON.stringify(trace)` with a final newline. Its `kind` is
`motion-trace` and its integer `version` is 1. A capture is one file whatever
its length; the headless runner writes up to 600 s of scored time for its
idle-class scenarios, and nothing in the reader limits the length.

`source` identifies the producer (`t2-3d`, `rendered` or `reference`), scenario
id, class and seed, source revision and dirty state, ordered pose/surface stage
ids, omitted production work, and provenance in `detail`. Classes are `idle`,
`talk`, `gaze`, `emotion`, `walk` and `react`. `rig` contains a free-text model
key (never a personal asset path), optional SHA-256, leg length in model units,
ordered humanoid bone columns, parent indices, bind offsets, physics-owned
slots excluded from the columns, eye source and finger availability.
Parent indices precede their children; -1 identifies a root. Missing canonical
bones attach to the next present ancestor. Bind offsets are parent-relative
displacements expressed in trace axes, not bone-local axes. Secondary bones
(hair and skirts) never become columns. A both-eyes control is copied into both
eye columns; without an eye source there are no eye columns.

Trace axes are +Y up, +Z forward at rest and +X = Y cross Z. Quaternions use
Hamilton multiplication and `(x,y,z,w)` order; `a*b` applies b first.
For bone world orientation W and bind orientation W0 with the model root at
identity, N = W*conj(W0). Heading yaw is the unwrapped `atan2(f.x,f.z)` for
`f = N_hips*(0,0,1)`. The hips column stores `Ry(-yaw)*N_hips`; every other
column stores `conj(N_parent)*N_bone`. Bind rotations therefore become identity,
and helper joints, IK, grants and physics fold into the recorded humanoid
world orientations. Every stored quaternion is normalised, with w >= 0 on
frame zero and its sign chosen for a nonnegative dot with the previous frame.

`frames` is the total frame count. `hz` is the nominal sample rate (60 headless;
median observed rate for rendered captures), while per-frame time is
authoritative. `scoredFrom` is the first scored motion time; earlier samples
are warm-up. Three base64 strings hold little-endian float32 blocks:

| Block | Float count | Order |
| --- | --- | --- |
| `rot` | frames * bones * 4 | Frame, bone column, x/y/z/w |
| `root` | frames * 4 | Hips world x/y/z in model units, then unwrapped yaw in radians |
| `channels` | frames * 9 | Frame, channel in the fixed order below |

Channels are `time`, `wall`, `voiceLevel`, `speaking`, `targetX`, `targetY`,
`targetZ`, `locomotionMode`, `gaitWeight`. Time and wall are seconds since
frame zero; headless wall equals motion time, and motion time sums pipeline dt.
Voice level and gait weight are 0..1; speaking is 0 or 1. The target is a world
point in trace axes and model units. Locomotion modes are 0 idle, 1 turning,
2 starting, 3 walking, 4 stopping. Missing scalar channels use NaN.
Rotations, root values, motion time and wall samples must be finite; time
strictly increases. All other scalar channels permit NaN for absent data but
never infinity. Leg length must be finite and greater than zero, rest offsets
must be finite, and parents must match the canonical nearest present ancestor.
The codec preserves every float32 bit, including missing-value NaN payloads.

`events` are sorted by motion time `t` and use the shared discriminated union:
gaze jumps (yaw/pitch in radians), emphasis, emotion pulse/hold/placebo,
gesture, gait lift-off/heel-strike, goal, touch, mode, or marker. Gaze and
emphasis events distinguish scenario labels from derived observations.
Emotion trials carry optional trial ids for pooling, as documented above.

The recorder grows in 600-frame chunks and drains after stopping. Header and
events accompany only a drain beginning at frame zero. Full 600-frame chunks
can concatenate as base64 without re-encoding; a final partial chunk ends the
stream. Raw blocks for a typical 54-bone, 60 s, 60 Hz trace occupy about 3.3 MB,
or 4.4 MB as base64, plus metadata and events.

`readTrace` and `parseTrace` return the validated trace plus decoded blocks.
They throw typed structural refusals named `trace-unreadable`, `trace-kind`,
`trace-shape`, `trace-nonfinite`, `trace-unnormalized`, or `time-nonmonotonic`;
these are never scored. Arithmetic overflow in prepared kinematic signals also
refuses as `trace-nonfinite` before detectors run. Nonfinite metric values or
contributing samples fail applicable gates with `undefined: nonfinite`.
Quaternion norm tolerance is 1e-3. The gate also checks rate, frame gaps,
duration, rig completeness and reference-band policy.

## PR evidence

`pnpm evidence status [<pr number>] [--base <ref>]` lists the evidence a branch's change needs and whether its open pull request shows it, so a missing screenshot or clip shows up before review instead of during it. It reads the changed paths since the merge base with `--base` (default `origin/main`, the same as `pnpm perf:cost check`), working tree included, and the body of the named pull request or of the branch's open one. Run it after filing; it exits 1 while anything is `missing`.

| Need | When | Met by |
| --- | --- | --- |
| `checks` | Every change | `pnpm verify` lint, typecheck, and test at HEAD with the current tree and no failed step, read from the verify history (`runs.jsonl` in the common git directory's `airi-verify`, or `AIRI_VERIFY_HISTORY_DIR`) |
| `shots` | A `.vue` or style file under an app or package `src`, stories and tests aside | Two or more images attached to the body |
| `clip` | Natural, Live2D, or MMD body motion paths, the ones `pnpm verify` lists follow-ups for | A video attached to the body: `pnpm lab:motion3d clip --compare` for MMD |
| `identity` | MMD body paths, unless `pnpm qa:motion3d affected <merge base> HEAD` prints NOT AFFECTED | A `qa:motion3d diff` summary line (`pairs: ...`) in the body |
| `perf` | Render-loop paths (`src/track/paths.ts`), tests aside | A [cost check](#cost-check) report line whose base is the same merge base and whose tip is HEAD, or an ancestor of HEAD with no render-loop change since. An `off` report also needs an `Accepted cost: <reason>` line |

Attachments count as `gh pr edit --attach` writes them: an image as `![alt](https://github.com/user-attachments/assets/...)`, a video as that URL alone on a line. A body line `Not run (<need>): <reason>`, for any need but `checks` and `perf`, turns a `missing` need into `not-run`.

Exit codes: 0 nothing missing, 1 something missing, 2 a usage error.

## QA store

`.temp/qa` can be a symlink to a shared folder, such as a NAS share both machines mount, so every run, screenshot, and clip lands there without extra flags. `AIRI_QA_STORE` in `.env.qa` names the folder by absolute path on each machine. `pnpm qa:setup store` links `.temp/qa` to `<store>/<machine>/<checkout>`, where `<machine>` is `linux` or `mac` and `<checkout>` is the checkout's directory name. It repairs a link that points elsewhere, replaces an empty local folder, and refuses a local folder that holds runs: copy those into the store folder and remove the local one first. `pnpm wt new` links each new worktree after its install. `pnpm wt rm` and `git clean` remove only the link, never the store folder.

A NAS mount is usually `hard`, so a write to a store that is gone blocks forever. `createRun` and `qa:bench` therefore check, in a child process killed after 5 s, that a linked `.temp/qa` answers and is writable, and stop with the fix otherwise. The `qa-store` doctor row fails on such a link and warns while `.temp/qa` is still local. Commands that write elsewhere with `--out` are not checked.

A launched app keeps its temporary Chromium profile in `.temp/qa-profiles/<run>`, on local disk, not in the run directory. This holds for every command that launches the app, `qa:bench` and `measure --pairs` included. On an NFS store the renderer's storage stalls and the app never becomes ready. Teardown removes the profile.

## Evidence

After argument and environment checks pass, `pnpm lab:model run` and `pnpm lab:model score` create unique runs under `.temp/qa/<timestamp>-<tool>-<label>/`, as do the app session commands. `qa:bench` puts each launch's run in `<out>/<scenario>-<n>`, and `measure --pairs` puts its runs in a scratch directory that it removes; neither writes a `run.json` (a bench launch writes its `summary.json`). Each run's `run.json` records its command, source SHA, dirty state, relevant `APP_*` and `AIRI_QA_*` environment values, gate provenance when applicable, artifact hashes, and result. `pnpm qa:live2d-rig` prints its summary and writes only the `--out` trace.

`pnpm qa:doctor` prints its findings, including with `--warm`, and creates no run directory or manifest.

Run output and evidence are not committed.

## Bridge gates

The motion QA bridge is development-only and uses remote debug; it adds no listening port. Registration requires all three gates: a development build, `APP_REMOTE_DEBUG=true`, and `APP_MOTION_QA_BRIDGE=true`. The bridge uses typed Eventa commands as one dispatcher and validation boundary, not as an isolation or security boundary. Production bundle checks verify that bridge markers are absent.

The `deleteAllData` verb runs "Delete all data" in the stage window through the same function as the Data settings page: the state registry, then the host step that the app provides. It answers `{ ok: true }` or `{ ok: false, error }` with the first failure's message, so a check can assert on it. Call it as `AppSession.deleteAllData()` or, on an `AppSessionCore`, as `core.bridge.call('deleteAllData', undefined, timeoutMs)`. It has no MCP tool.

## T2 status

T2 is GO, path A. The Cubism Core and ForBOOTH rig ran in Node without a GPU using two documented global shims. Across 600 frames and 281 parameters, Node and Chromium differed by 0; the negative control differed by 30. The measured Natural, adapter, and physics loop reached 55.19x real time. The runner skips mesh deformation because it reads but does not write parameters and costs about 90% of a frame. `pnpm qa:live2d-rig` runs it on one emotion trial; `src/t2/runner.test.ts` runs it when `AIRI_QA_RIG_FORBOOTH` is set. The statistical Live2D gates, the T1 simulator, the scorer validation, and the rendered Live2D T3 harness were removed on 2026-11-17; Live2D gates come back on `lab:motion3d`'s gate pattern when needed. The [motion QA levels ADR](../../docs/ai/adr/2026-10-20-motion-qa-levels.md) records the removed design.

### Live2D idle on screen

A parameter trace does not say what a viewer sees: the same head angle moves one rig's picture four times as far as another's, and a rig's physics can turn a smooth head into a ringing arm. `pnpm qa:live2d-rig --idle <seconds>` measures the picture. It runs Natural's idle from the product posture home (posture, gaze, blink, and breath; the sink performs no idle acts) for 30 to 3600 s, deforms the mesh every frame, follows the centre of every drawn part, and leaves out the first 5 s while the physics settles. Every distance is in % of the model's drawn height, so rigs compare. On a character drawn 400 px tall, 0.25 % is one pixel.

| Field | Meaning |
| --- | --- |
| `headMarker` | The parameter whose drawables mark the head: `ParamMouthOpenY`, else `ParamMouthForm`, else `ParamEyeBallX`. A silent idle leaves the mouth shut, so those parts move only with the head. |
| `head.perMinute`, `head.median`, `head.p90` | Head moves per minute and the net travel of the median and 90th-percentile move. A move is a span faster than 0.3 %/s that travels at least 0.1 %; pauses under 0.1 s do not split it. A shorter span is under a pixel on a character 1000 px tall and is not counted: continuous sub-second head motion breaks into such spans on a rig that moves far per degree. |
| `head.smallShare` | Share of head moves under 0.25 %: moves a viewer sees as a twitch, not as a move. |
| `head.stillShare`, `head.sd` | Share of frames outside a move, and the spread of the head's position. |
| `picture.sd`, `picture.speed` | Spread and mean speed (%/s) of the drawn parts, each weighted by its area. |
| `picture.quickReversalsPerMinute` | Direction changes of a part along its main axis that come at most 0.6 s after the previous one, with at least 0.2 % of swing, weighted by area. Ringing physics scores high; a slow sway scores zero. |
| `headAnchor` | How many drawn parts mark the head for `excursions`: parts that no mouth, eye direction, or blink input moves, and that each head axis moves no more than twice as far as it moves the median face part, with at least one axis moving it at least 0.05 % and half as far as the face. The face sits on the head, so the band keeps out a torso or sleeve that follows the head through physics. |
| `excursions` | The head anchor's movements away from where it rested: `movements`, `returns`, `perMinute`, and the `median` and `p90` peak distance. A movement departs 0.1 % from the closest point since the last one and returns when it comes back within a quarter of its peak; a hold of 1 s elsewhere ends it without a return. Two nods that come home count as two movements with two returns, where `head` counts none. `null` when `headCoverage` has a gap. |
| `headCoverage` | The [head controls](#head-controls) on this rig: `measured`, and the `gaps` that leave `excursions` out. |
| `channels` | How far each posture channel and breath moves the picture from its minimum to its maximum with the physics settled: the area-weighted `mean` and the `max` of one part. `null` marks a channel the rig's physics owns. |

#### Head controls

The `head` marker follows the mouth, so it moves when she speaks, and on some rigs with the eyes. `excursions` uses the head anchor instead. `pnpm qa:live2d-rig --controls` checks the anchor on the real rig with its physics. Each control runs on a fresh model with every other parameter at its default, settles for 3 s, and drives two raised-cosine cycles of one second out and back, then holds for 1 s. A face control drives each parameter to the end of its range furthest from its default, so an open eye closes:

| Control | Drives | Passes when |
| --- | --- | --- |
| `mouth` | `ParamMouthOpenY` and `ParamMouthForm` | The anchor makes no movement. |
| `eyes` | `ParamEyeBallX` and `ParamEyeBallY` | The anchor makes no movement. |
| `blink` | `ParamEyeLOpen` and `ParamEyeROpen` | The anchor makes no movement. |
| `headTurn` | `ParamAngleX`, `ParamAngleY`, and `ParamAngleZ` halfway to their maximum | The anchor makes at least one movement. |

A rig without a head anchor, a control the rig has no parameter for, a face control whose parameters move no drawn part (`silent`, read on a pose without physics), and a failed control are coverage gaps. A rig with a gap is not `measured`: leave its head measurements out of conclusions about head gestures and review its playback by eye. A rig that does not load is a gap as well, and the other rigs still report. The command exits 0 when it ran, whatever the gaps; read `measured` and `gaps` per rig.

Compare two runs of one rig, seed, duration, and `--hz`. `--hz` steps the model at another frame rate, which shows whether a rig's physics depends on it. The numbers describe size and jerk, not feel; naturalness goes to [motion review](../../docs/ai/context/testing.md#motion-review).

### Live2D idle acts through the mind

`pnpm qa:live2d-rig --idle` runs no idle acts. `pnpm qa:live2d-mind` runs the same T2 rig with the character mind deciding them, hosted as the Live2D stage hosts it: `MindHost` lends the mind the stage, the stage's conductor performs its orders, Natural's idle reports reach it, and its idle wake fires on the sim clock. The drive is Natural's all-zero neutral drive at rate 1, without the whole-body flag or errands. No music, sleep pressure, request or interruption reaches a run unless the command or test adds one. Equal options give byte-identical traces and timelines.

The timeline keeps four things apart. An `order` is an idle act the mind dispatched, with `requested` set for a manual request. A `start` carries its `origin`: `autonomous` for the mind's own schedule, `manual` for an `idle-play` request as the Natural lab sends it, and `cue` for body language around a line. A `refused` order is one Natural could not start. An `end` with `how` other than `finished` is an interruption. A `declined` entry is a refusal by the mind before any dispatch. A `request` is logged when a manual request is sent; while idle activities are off the mind declines it with the reason `disabled`.

`act` deforms the mesh, runs the same scenario as the base idle, and prints each start with the peak change of `ParamAngleX`, `ParamAngleY`, `ParamAngleZ`, `ParamEyeBallX` and `ParamEyeBallY` from its value at the start, in the run and in the base idle over the same window. It first runs the head controls of `qa:live2d-rig --controls` and prints them as `headCoverage`. On a rig that passes them, each start also carries `head`: the head anchor's peak travel from its position at the start in % of model height, with its excursions, in the run (`run`) and the base idle (`base`), and `deviation`, how far the run's head moved away from the base idle's, measured from their offset at the start. On a rig that fails a control these are null and the gaps are listed. `deviation` cancels the base idle's own drift only while the two runs still match at the start, so read it for an act requested early in a session; later in a session, compare `run` with `base`. Each start also names its order's `seed`, so a request at the same time in `idle` and `watching` can be checked for the same performance. `--play look-up@150` requests an act at 150 s, as the Natural lab does. `--out <dir>` writes `events.json` (inputs, acts and the whole timeline), `head.json` (the head controls and the anchor's path in both runs) and both traces.

`pace` runs every seed for the given minutes in each mode without deformation, about 4 s for ten simulated minutes. It reports per mode:

| Field | Meaning |
| --- | --- |
| `meanStartsPerSpan`, `meanDistinctPerSpan` | Autonomous starts and distinct acts per session, including `emptySpans`, sessions without a start. A mode change inside a session starts a new span. |
| `interruptedStarts`, `refusals`, `manualStarts` | Autonomous starts that ended early, which still count as starts; autonomous orders Natural refused, which do not; manual starts, which pacing leaves out. |
| `waits` | Seconds from the span's start, or the end of the behavior before, to each autonomous start: `n`, quantiles and `max`. A wait still open at the end of the span is `censored` and left out. |
| `repeats` | The third start of each A-B-A among the span's consecutive autonomous starts, where A differs from B and runs may overlap, over all autonomous starts. History resets at every session and mode change. `share` is null when the mode had no start. |

To compare a change of pacing or repertoire with its base, run the same command at both commits and pass the base's report to `--compare`; reports whose seeds, minutes, rate, modes, drive or rig differ do not compare (exit 2). The rig is its model file name and a fingerprint of the files the run reads. To collect the clean reference, create a worktree at the base with `pnpm wt new <name>`, run `pnpm --silent qa:live2d-mind pace --out <dir>/base.json` there, then at the tip run `pnpm --silent qa:live2d-mind pace --out <dir>/tip.json --compare <dir>/base.json`. The default is seeds 1 to 100, ten minutes, idle and watching. The numbers are opportunities under neutral inputs, not what a busy user sees; judge the timing from playback.

`src/t2/mind-session.test.ts` checks the run on the ForBOOTH rig when `AIRI_QA_RIG_FORBOOTH` is set: replay, start and release, interruption by an emotion and by a request, a refused request, idle activities off and back on, and the paired base idle.

### Desktop takes

The headless runs above say what the mind starts and how far the rig moves. They do not say how a long session feels at the size a user sees her. `pnpm qa:take` records one unforced session of the real app for a person to watch:

```bash
pnpm qa:take --model <model folder, zip, or file> --out <new dir> [--watch 300] [--idle 300] [--seed 1] [--kind live2d|mmd|vrm]
```

It launches the app on a fresh profile with the window stage at its default size, imports the model, and turns on Natural, idle activities, and cursor and chat attention. It then records `--watch` seconds of a scripted user working beside her and `--idle` seconds without input as one continuous screencast in real time. Nothing is requested or overridden. The only controlled inputs are the desktop's: the bridge's `holdDesktopInput` command reports the input idle time with an unlocked desktop, no screen change and no system audio, and the real cursor moves. While watching, the scripted user types every 1.5 to 4.5 s and moves the pointer every 4 to 20 s to a random point beside the stage window; `--seed` picks the user, so a retake replays the same input. During the idle span the input idle time starts at the 10 s watching threshold and runs, at most at real time, to 10 s short of the 300 s away threshold, so the whole span stays idle and present. The cursor moves through the macOS warp of the [pointer backend](#pointer-platform-preflight); on other platforms it stays still and watching rests on the input idle time alone, and `take.log` says so. On Linux, start it through `pnpm qa:display run --`.

`--out` must not exist. It receives:

| File | Holds |
| --- | --- |
| `take.mp4` | The uncut take at 60 fps, at the stage's device pixels. |
| `states.jsonl`, `events.jsonl`, `user.jsonl` | The bridge `state` once a second, every bridge event, and each scripted input, timed in seconds from the start of the recording. |
| `timeline.json`, `review.md` | Per span: the planned and credited seconds, the seconds not credited and why, autonomous starts, distinct acts, short repeats as `pace` counts them, cursor episodes, and the seconds each app was frontmost; then every act start with its time in the video, end, order and mode. |
| `page-errors.json`, `app.log` | Renderer errors from every window and the app's own log, which holds Chromium's GPU warnings. |

Run a take alone. The real cursor and the frontmost app are inputs too: another app session, a second take, or a person at the machine moves the same cursor and takes the front, and changes what she notices. The frontmost-app line in `review.md` shows another app's window as `(other)`; retake when it does. The take runs the dev server of its checkout, so an edit to that checkout reloads her page mid-take; run takes from a worktree nobody edits while they record. `review.md` ends with a retake note when the stage lost its bridge. The take starts the app with `APP_DEBUG=0`. Otherwise a dev build opens a detached DevTools window, and when the scripted pointer rests on its element tree, Chromium paints the highlight of the hovered element over her page in the recording.

A second counts toward its span only when its sample shows the span's own mode, the user present, no sleep under way, and the model loaded. An act's order is `autonomous` when the mind's own schedule dispatched it within a second before it started, `requested` for a manual order, and `unordered` for a start without an idle-act order, such as a cue before a line.

A span's planned seconds are not its credited seconds. Time without a usable sample, such as the moment before the first sample, counts as `missing-sample`, and time sampled in the other mode counts as `other-mode`; she stays in watching for a moment after the switch, so the idle span usually loses a second or so that way. To credit at least five minutes in each mode, plan a margin, for example `--watch 310 --idle 320`, then read `creditedSeconds` for each span in `timeline.json`. The table in `review.md` rounds to a tenth of a second, so it can show 300.0 s for a span that falls short. When a span falls short, keep that take and record a new one into a new `--out` with a larger margin for the short span. The same seed, `--watch` and stage geometry replay the same scripted user, so raise only `--idle` when you want the watching input unchanged.

To review a take, watch it at normal speed at desktop size, then step through `review.md` and note strong and weak moments by their time. For a closer look at one act, `ffmpeg -ss <start> -t <seconds> -i take.mp4 -vf "fps=4,crop=<w:h:x:y>,scale=-2:200,tile=8x3" -frames:v 1 sheet.png` lays its frames out a quarter second apart. Keep takes of private rigs local. The timeline counts and describes; it gives no verdict on how she looks.

## Architecture

Eight commands drive the real app through one rendered run, `AppSessionCore` in `src/session/app-session.ts`: `qa:smoke`, `qa:app`, `qa:take`, `qa:host smoke`, the [scripted app session](#scripted-app-sessions) behind `qa:mcp`, `qa:stage handoff`, each `qa:bench` launch, and each `qa:stage measure --pairs` launch. `AppSessionCore.open` refuses to start while the worktree already runs the app (`WorktreeBusyError`, which each command maps to its own refusal; its message lists the PID and command line of each process and how to stop them: `pnpm qa:display down --name <session>` inside a QA display; elsewhere `pnpm dev:top kill <worktree> --yes`, and `pnpm dev:top kill <worktree> --orphans --yes` for a process whose parent has exited), creates the run directory and its local profile, and starts the replay LLM when the command passes a script. One `start` call then runs the same ordered steps for every command:

1. Launch `stage-tamagotchi dev` on the run's fresh profile (`launchStageTamagotchi`), write its output to the run's `app.log`, and record its root process in `run.json` (`qa:bench` launches and `measure --pairs` runs write no `run.json`). The launcher does not pass `ELECTRON_RUN_AS_NODE` on, because a shell started by an Electron app sets it and Electron would then start as plain Node.
2. Connect to the stage window over CDP (`connectStage`) and record the process tree (`trackTree`).
3. Optionally start a `PageErrorCollector` over every window.
4. Run the command's own preparation, such as waiting for the dispatcher.
5. Seed the replay LLM's provider settings in the client databases, when the run has one.
6. Complete onboarding (`completeOnboarding`) and close its window, unless the command skips it.
7. Optionally wait for the motion QA bridge (`MotionQaBridgeClient.waitForBridge`). The wait fails as soon as the app exits.

`importModel` zips a model folder, `.pmx`, or `.pmd` into the run's `model.zip` and imports it through the bridge. By default every step after the launch is raced against the command's abort signal. `qa:host smoke` uses `abortMode: 'after-connect'` instead: an interrupt during startup lets the stage connection finish, so teardown still closes the browser gracefully. `teardown` stops the collector, closes the browser, kills the owned process tree, removes the profile and `model.zip` only when no run process is left (`teardownRun`), waits for the launch's process group to exit, and closes the replay server. It also works after a failed or interrupted start. Each session starts once. Each command still owns its CLI flags, its checks before the run, its evidence files, report, `run.finish`, and exit code.

## When to use

Use this package when a change needs proof: a headless motion run or identity diff, a model test, an app session, a stage gate, or a perf comparison.

## When not to use

Do not use this package from product code or for ordinary development commands. It does not replace unit tests. For motion quality scores, LLM evaluation, or character-state simulation, use [`@proj-airi/lab-tools`](../lab-tools/README.md); how motion feels is a person's judgment in [motion review](../../docs/ai/context/testing.md#motion-review).
