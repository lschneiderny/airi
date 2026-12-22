# Motion review

The owner judges how motion feels on the [motion review site](../../../../apps/motion-review/README.md), later and in their own time; nothing waits for a judgment, and judgments inform tuning, never landing. The `review` commands make what the site plays and read what the owner said: [scenes](#scenes), [fix reviews](#fix-reviews), [word examples](#word-examples) and [findings](#findings).

## Scenes

```bash
pnpm lab:motion3d review scene <run directory> [--reference <run directory>] [--store <motion-review directory>]
```

A scene is what the owner watches in a [scene review](../../../../docs/ai/context/glossary.md#scene-review): one run's [pose recording](../../../qa-tools/README.md#pose-recording), and beside it a reference recording of captured human motion on the same rig where one exists.
`scene` copies the `pose.json` and `pose.bin` of the run, and of the reference run when `--reference` names one, into `<store>/<scene id>/` and writes `scene.json` (`airi.motion-review-scene/v1`: the scenario, the model's hash, and each run's commit, seed and directory).
`--store` is a directory named `motion-review`, by default `.temp/qa/motion-review`, which is in the QA store when `pnpm qa:setup store` linked it.
The scene id ends in a hash of the recordings.
The command then prints the scene as the review store reads it back.
The [motion review site](../../../../apps/motion-review/README.md) plays the scene.

It refuses (exit 2) a run directory without a pose recording, a recording that names no model hash, a reference recorded on another rig or of another scenario, a `--store` of another name, and a scene that the directory already holds or that another write has started. The reference may differ in seed and in commit. Any other failure exits 1.

The review store is one interface, `ReviewStore` in `src/t2-3d/review/store.ts`, with two adapters: `FolderReviewStore` in `src/t2-3d/review/folder-store.ts` for the folders, and `MemoryReviewStore` for tests.
It lists the scenes, the [fix reviews](#fix-reviews) and the [word examples](#word-examples) of a `motion-review` directory, or of a QA store root, where it reads every machine's and checkout's `motion-review` directory.
It serves an item's recording files by name, and it appends what the owner says to the item's `review.jsonl`: a mark, a rating or a retraction for a scene.
Appending is its only write.
A directory with none of `scene.json`, `fix-review.json` and `example.json` is not listed.
Two checkouts that made an item from the same recordings hold it under one id; the store lists it once, with the entries of both directories.

A [mark](../../../../docs/ai/context/glossary.md#mark) is a motion time, a body part, an optional word and an optional note, with its session and its order in the session.
A session is named by the time it started, so a scene's latest session is the one whose name is the latest time.
The session and the order identify a mark.
A later mark with the same two revises it, which is how a word or a note is added.
A retraction with the same two takes the mark back, and a mark appended after that puts it back.
The store refuses a retraction of a mark it does not list.
`scenes()` reads a scene's entries oldest first by their `at` and lists each mark as last revised.
The marks taken back are in `takenBack`, each as it was last listed, so a page can put one back and gives none of their orders to a new mark.

A [rating](../../../../docs/ai/context/glossary.md#rating) is "not there", "close" or "acceptable", with the commit of the recording it was given on; the store refuses a rating that names another commit.
A rating stays with the scene it was given on.
`standingRating(scenes, scene)` reads the rating that counts for a scene: the latest one given on any scene of the same scenario and rig, so a rating carries forward to a later recording and nothing is copied.

The schemas of both kinds of item and of their entries are in `store.ts`, which imports no Node module, so a browser page can import it. The package exports both files as `@proj-airi/lab-tools/t2-3d/review/store` and `@proj-airi/lab-tools/t2-3d/review/folder-store`.

## Fix reviews

```bash
pnpm lab:motion3d review fix <run before the fix> <run after the fix> --issue <number> [--fault <the owner's words>] [--store <motion-review directory>]
pnpm lab:motion3d review answers [--store <motion-review or QA store directory>]
```

A [fix review](../../../../docs/ai/context/glossary.md#fix-review) asks the owner whether one fix removed the fault it answers.
`fix` copies the pose recordings of the two runs into `<store>/<fix review id>/` and writes `fix-review.json` (`airi.motion-review-fix/v1`).
The [motion review site](../../../../apps/motion-review/README.md#reviewing-a-fix) shows the two recordings on a left and a right side that have no name until the owner's answer is saved.
A hash of the fault as the page states it and the two recordings decides which side shows the recording before the fix, and `fix` stores it as `beforeSide`. The owner cannot foresee it, a reload shows each recording where it was, and a second checkout that makes the same fix review gives it the same sides.
The fix review's id ends in the start of that hash and names neither run's commit, because the page shows the id in its address.
`--store` works as it does for `scene`.

`--issue` is the number of the issue on `lschneiderny/airi` that the fix answers. `fix` reads its title, body and comments once with `gh issue view` and stores what the page shows, so the site never asks the tracker. The page states the fault in the owner's own words where it has them:

- When the issue's body carries a [finding's key](#findings) for the runs' scenario and rig, the fault is each mark the owner made on that body part that the issue cites: its body or one comment names the mark's scene id and its session, as a filed finding does.
  The mark is shown with its word and its note.
  A key names a body part only, so a mark in a scene or a session the issue never cited may describe another fault and is left out.
- `--fault` quotes the owner's description of the fault, and the page then shows those words and no mark. Use it for an issue that no mark describes, such as one filed before the site took marks, and when the marks the command would show are not all the fault this fix answers. Pass the owner's words, not a summary of the fix.
- The issue's title is always shown.

`fix` refuses (exit 2) runs that differ in scenario, seed, rig or warm-up, runs that hold the same poses, a run without a pose recording or without a model hash, an issue whose keys all name another scenario or rig, a `--store` of another name, and a fix review that the directory already holds.
The same two recordings with the same statement of the fault are the same fix review.
With another statement, such as other `--fault` words, they make another one.
When `gh` cannot read the issue it exits 1 and writes nothing.

The owner answers two questions.
"Is the fault gone?" takes yes, partly or no, and for yes and partly the side on which it is gone.
"Did anything get worse?" takes no or yes, and yes needs at least one mark, which names the side where the part looks worse.
Because the sides have no name while the owner answers, the answer and the marks name sides, and the store's manifest reads them back into the recordings before and after the fix.

The store keeps these as entries of the fix review's `review.jsonl`:

- A mark is a scene's mark with a `side`. It is revised and taken back as a scene's mark is.
- An `answer` has `gone`, `goneSide` and `worse`. The store refuses one that says the fault is gone without its side or not gone with one, one that says something got worse while no mark is listed, and one that says nothing got worse while a mark is.
- An `answer-retraction` takes back the answer that stands. The answer stays in the file. The store refuses a retraction when no answer stands.
- While an answer stands the store takes nothing but its retraction, so the marks an answer was given with do not change under it. To answer again, the owner takes the answer back first.

`fixReviews()` lists each fix review with its marks, the answer that stands, `revealed` and `blind`. `revealed` is true once any answer was saved, also one taken back since: from then on the owner has seen which side is which. `blind` is true when the answer that stands is the first one ever saved.

`answers` prints every fix review of the store, by default of `AIRI_QA_STORE` or else `.temp/qa/motion-review`: its issue, its two commits, the answer with each side read back into the recording before or after the fix, and what to do with the issue.
Only "yes" on the recording after the fix closes an issue.
An answer that the fault is gone on the recording before the fix means the fix did not remove it.
A mark that is worse on the recording after the fix prints the key its issue carries; a mark that is worse on the recording before the fix is something the fix made better.
The command changes no issue.
The [motion-qa skill](../../../../.agents/skills/motion-qa/SKILL.md) says what an agent does with an answer.

`faultOf` and `fixReviewLines` in `src/t2-3d/review/fix-reviews.ts` are the pure functions behind the two commands.

## Word examples

```bash
pnpm lab:motion3d review examples --model <pmx> [--words <word>,...] [--store <motion-review directory>] [--runs <new directory>]
```

A word example teaches one of the eight [mark](../../../../docs/ai/context/glossary.md#mark) words: a run with one generator broken on purpose so that the word's fault is plain, beside the unbroken run of the same scenario, seed and model.
`examples` records them with `qa:motion3d run` at this checkout: for each scenario the words need, the unbroken run once, then each word's run with its [`--fault`](../../../qa-tools/README.md#run), 30 s at seed 1 with the scenario's own warm-up.
It keeps the runs in `--runs`, by default a new directory under `.temp/qa/word-examples`, and copies the two pose recordings of each word into `<store>/<example id>/` with `example.json` (`airi.motion-review-example/v1`: the word, the scenario, the model's hash, both runs, and the recipe: the fault's name, what it breaks, and the `qa:motion3d run` arguments of the broken run).
The unbroken run takes the same arguments without `--fault`, so the recipe makes the example again on a later commit.
`--words` builds only the words it names.
`--store` works as it does for `scene`.

`WORD_EXAMPLES` in `src/t2-3d/review/word-examples.ts` says which fault and scenario each word uses. Each fault exaggerates one thing and changes no other bone:

| Word | Scenario | Fault | What is broken |
| --- | --- | --- | --- |
| stiff | talk | `head-held` | The head and neck hold their average pose while she talks. |
| floaty | talk | `arms-lag` | The arms follow their generator 0.35 s late and smoothed. |
| jerky | walk | `arms-stepped` | The arms take a new pose 7.5 times a second. |
| sliding | walk | `feet-travel-x0.5` | Each foot moves half as far as the body travels, so it slips. |
| too much | walk | `arms-swing-x3` | The arm swing is three times its size. |
| too little | talk | `arms-x0.2` | The arms gesture at a fifth of their size. |
| off-balance | stand (`idle`) | `trunk-lean-14` | The upper body leans 14 degrees to one side with nothing below making up for it. |
| clipping | talk | `arms-in-12` | Both upper arms turn 12 degrees in, so the hands and forearms pass into the body. |

The store lists examples with `examples()`, apart from scenes and fix reviews, and refuses every entry for one: an example is never rated, marked or answered, so it never reaches `findings` or `answers`. A later build adds new examples beside the old ones; the site shows the latest of each word.
`examples` refuses (exit 2) a broken run that holds the same poses as the unbroken one, runs that differ in scenario, seed, rig or warm-up, and an existing `--runs` directory.
An example the store already holds is kept, so a build run again adds only the words it lacks.
It exits 1 when a run fails.

## Findings

```bash
pnpm lab:motion3d review findings <scene id> [--store <motion-review or QA store directory>] [--run <run directory>] [--reference <run directory>]
```

A [finding](../../../../docs/ai/context/glossary.md#finding) is a mark with what an agent needs to act on it.
`findings` prints one for each mark of the scene's latest session, in the session's order, which is the scene's [worst-first](../../../../docs/ai/context/glossary.md#worst-first) list.
The latest session is the one that started last.
A mark that was taken back is no finding; the command says how many it left out and which earlier sessions the list replaces.
When every mark of the latest session was taken back, the scene's list is empty and the command says so.
It reads the store through `ReviewStore`, by default `AIRI_QA_STORE` or else `.temp/qa/motion-review`. Without a scene id, or with one the store does not hold, it lists the store's scenes and exits 2.
It writes no file and files no issue.

Each finding has:

- The mark: its place in the list, the body part, the motion time, the word and the note.
- The open issue for the same scenario, rig and body part, or that none is open.
  An issue belongs to a finding when its body carries the finding's key, `motion-review:<scenario>:<first 12 characters of the model's hash>:<body part>`, which the command prints.
  It reads the open issues of the fork with `gh issue list -R lschneiderny/airi`. When `gh` fails it says so and prints the findings without issues.
  After the findings it lists the open issues of the same scenario and rig whose body part the session does not mark.
- The body performer's channels that pose the part, and every generator that can move it, each with its file and symbol, in two groups: the generators that pose or place the part, and the ones that only move what it hangs from, such as the breath, which pitches the trunk under the head.
  The list says what a generator can do.
  It does not say which one moved the part at the mark; the events below narrow that down.
- The trace's state at the mark (gait mode, gait weight, speaking), what began before the window and still holds (the gait mode, the goal, an idle act, a held emotion), and every event within a second of the mark: heel strikes and lift-offs, gaze shifts, blinks, cues, gestures.
- A reading of the part within a second of the mark, from the recording's trace and beside it from the reference recording's trace at the same motion time.
- The [realism](realism.md) features that read the part, over the 4 s windows that hold the mark, beside the human P5 to P95 of the scene's class. Marks on the hips, the legs and the feet have none: no realism feature reads them.

Before the findings the command quotes the readings of the whole recording that exist for its class and judges nothing again: for a walk the requirement lines of `walk-form`, its head readings beside the capture walks, and `walk-pitch` beside its fit, and for every class with a human model the two `realism` distances.

A reading has one row for each quantity and four columns: the value at the mark, the range over the window, the range of the fast part, and the peak speed per second. The fast part is what a 0.5 s moving average leaves out, which is all of a motion at 2 Hz and a third of one at 1 Hz. The rows are:

- Each bone of the part on three axes of rotation against the bone it hangs from, in degrees: yaw to her left, pitch forward, roll to her right. A turn through 180 degrees reads as the turn it is. The head, the upper trunk, the hips and the feet are also read in the world, against the way she faces over the window.
- An arm as the performer's flexion, abduction, twist and elbow. A finger as the sum of how far its joints are turned from the rig's rest hand.
- Each joint of the part and the pelvis on three axes of position in the world, in leg lengths, from its mean place over the window: along her side, up and forward. Nothing is taken out, so a planted foot that slides reads its slide, and while she walks the range along her path is mostly her travel. The fast part holds no steady travel.

Limits.
A reading says how the part moved in one window; it does not say that this motion is the fault the owner saw, and it is no verdict.
The reference recording is read at the same motion time and need not be in step with the recording, so its ranges and speeds compare and its values at the mark may not.
The eyes are not read.
A rig's bones that the trace lacks, such as physics-owned ones, have no row.

A scene names the run directory its recording was copied from, on the machine that made it.
When that directory is not there, or its trace is of another scenario, rig, commit or seed because the directory was run again, the command says so and prints each finding with its mark, its candidates and its issue, without a reading.
`--run` and `--reference` name a run directory to read in its place; the same check applies.

The body parts' channels and the list of generators are `GENERATORS` in `src/t2-3d/review/body-part-generators.ts`. Its test fails when the body performer gains a module that the list does not name, when the performer builds a class of a generator module or `createPerformanceLayers` registers a layer that the list does not cite, when a channel poses no body part, and when a file or a symbol the list cites is gone.
It cannot see an existing generator that starts to write another block of channels, or a new writer outside the performer: change the list with the generator.
The join is the pure function `sceneFindings` in `src/t2-3d/review/findings.ts`, and the reading is `readPart` in `src/t2-3d/review/part-reading.ts`. The [motion-qa skill](../../../../.agents/skills/motion-qa/SKILL.md) says how a finding joins or opens an issue.
