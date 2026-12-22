# @proj-airi/motion-review

## Purpose

The motion review site plays a [scene](../../docs/ai/context/glossary.md#scene-review) for one judge on the local network. A Node server reads scenes from the review store, and a browser page shows the generated recording and its reference recording side by side on the model, with the model's real look and live hair and cloth physics. Beside the scene, the judge [marks](../../docs/ai/context/glossary.md#mark) what looks wrong and gives the scene a [rating](../../docs/ai/context/glossary.md#rating).

The site also plays a [fix review](../../docs/ai/context/glossary.md#fix-review): the recordings before and after one fix on two sides without names, beside the fault the fix answers and two questions about it. See [Reviewing a fix](#reviewing-a-fix).

With `?secondary` in the address, hair and cloth can also be compared between Bullet and the secondary solver. See [Bullet beside the secondary solver](#bullet-beside-the-secondary-solver).

A replay shows two captured runs of one body motion, each with the hair and cloth its own build's physics produced. See [Replaying captured runs](#replaying-captured-runs).

Both sides follow one clock and one camera. Turning or zooming one side turns the other, and the camera follows each model across the floor, so a walk stays in view. "Follow up close" keeps a hand, the head or the feet large in every side; see [Following a body part](#following-a-body-part).

## Usage

Make a scene from a headless run, then start the site from the repository root:

```bash
pnpm lab:motion3d review scene <run directory> --reference <reference run directory>
AIRI_MOTION_REVIEW_MODELS=/home/user/models pnpm -F @proj-airi/motion-review start
```

`start` builds the page and serves it with the scenes and the fix reviews. It prints the address to open. `pnpm lab:motion3d review fix` makes a fix review, as [Reviewing a fix](#reviewing-a-fix) describes.

`scene` writes to this checkout's `.temp/qa/motion-review` unless `--store` names another `motion-review` directory. The site reads `AIRI_QA_STORE` when it is set. If `pnpm qa:setup store` has not linked `.temp/qa` into that store, the two differ and the new scene does not appear: pass one directory to both, as `--store <directory>` and `AIRI_QA_STORE=<directory>`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `AIRI_QA_STORE` | `.temp/qa/motion-review` of this checkout | A QA store root, or one `motion-review` directory. The repository's `.env.qa` may set it. |
| `AIRI_MOTION_REVIEW_MODELS` | none | The folders that hold the models, separated like `PATH`. |
| `AIRI_MOTION_REVIEW_PORT` | `5183` | The port to listen on. |
| `AIRI_MOTION_REVIEW_HOST` | `127.0.0.1` | The address to listen on. The default serves this machine only. Set the machine's address on the local network, for example `192.0.2.10`, to open the site from another device. |
| `AIRI_MOTION_REVIEW_JUDGE` | `owner` | The judge's label, shown on the page. |
| `AIRI_MOTION_REVIEW_REPLAYS` | `.temp/qa/motion-replays` of this checkout | The directory of the replays that `replay` writes and the site lists. |

A recording names its model by the hash of the model file. The server looks for a `.pmx` or `.pmd` file with that hash under the model folders and serves that file and the files beside it, so the model's textures must be in the model's folder or below it. No model is copied into the store.

The site has no sign-in. Anyone who can reach the address can read the scenes, the fix reviews and the model files and can append marks, ratings and answers, so listen only on a network you trust.

### Keys

| Key | Action |
| --- | --- |
| `Space` | Play or pause |
| `,` and `.` | Pause and step one recorded frame back or forward |
| `[` and `]` | Slower or faster: 0.25, 0.5 or 1 times real time |
| `I` and `O` | Start or end the loop at the current time |
| `C` | Clear the loop |
| `M` | Mark this moment; a click on a body part then makes the mark |
| `Esc` | Drop the marked moment before a part is clicked; in the word help, go back to the review |

Slow motion shows each recorded frame for longer. It does not blend frames.

### Marks and the rating

Press `M` at the moment something looks wrong, then click the body part. Playback goes on. A click on a part without `M` marks the time of the click. A mark takes the motion time of the pose on screen, which is a frame or two behind the clock. The new mark opens in the list, where one of eight words and a note can be added; both are optional. A click on the time of a mark jumps to it, and clears a loop that does not hold that time.

"Take back" strikes a mark through and takes it out of the count. The store keeps it as taken back, so it stays struck through after a reload, and "Put back" returns it.

The list groups marks by review session. The first mark a browser tab makes on a scene starts a session, and a reload of the tab keeps it. "Start a new review" ends it, and "Continue" on the scene's latest review takes that one up again. The latest session is the scene's worst-first list.

A rating carries forward: the one that stands for the scenario and the model is the latest one, whichever recording it was given on. The rating control shows it when it was given on the recording on screen. Otherwise the control is empty and the line under it names the rating that stands and its recording, and any choice rates the recording on screen.

Each of these is appended to the review store at once, and the store changes nothing it holds. A word, a note and "Put back" append the mark again, and "Take back" appends a retraction. The [motion review doc](../../packages/lab-tools/docs/motion3d/review.md#scenes) describes how the store reads them. `marking.test.ts` covers how the page groups and orders marks.

### What the words mean

"What the words mean" in the page's header opens the word help over the scene or the fix review. It lists the eight mark words, each with one plain sentence, and plays the chosen word's [example](../../docs/ai/context/glossary.md#word-example): a run with one thing broken on purpose so the fault is plain, headed "Broken on purpose", beside the same run unbroken, headed "Unbroken". The line over the sides says what was broken. The example plays with the same player, keys and hide toggles as a scene, and takes no marks or rating.

The scene or the fix review behind the help stays open and pauses. Its time, its loop, a marked moment and a note being typed are kept, and none of its keys work while the help is shown. "Back to the review", `Esc` or the header button again close the help.

Build the examples into the store the site reads with `pnpm lab:motion3d review examples --model <pmx> --store <motion-review directory>`; the [motion review doc](../../packages/lab-tools/docs/motion3d/review.md#word-examples) describes the command and what each example breaks. When the store holds no example of a word, the help says how to build them and still shows the words and their sentences. The help shows the latest example of each word. `word-examples.test.ts` covers which example a word shows and the names of the sides.

### Reviewing a fix

Make a fix review from the run before the fix, the run after it and the issue the fix answers:

```bash
pnpm lab:motion3d review fix <run before the fix> <run after the fix> --issue <number> --fault "<the owner's words>"
```

The [motion review doc](../../packages/lab-tools/docs/motion3d/review.md#fix-reviews) describes the command, what it refuses and what the store keeps. The fix review appears in the page's list as "Fix review", with its scenario and its issue.

The two recordings play on a side called "Left" and a side called "Right". A hash of the recordings decided which side shows the recording before the fix when the fix review was made, and the page does not know it. Beside the sides, the page states the fault the fix answers in the owner's own words as far as the store has them: the words given with `--fault`, or else the marks on the issue's body part that the issue cites, with their word and note. The issue's title follows.

The page asks two questions:

- "Is the fault gone?" takes yes, partly or no. Yes and partly also take the side on which it is gone, because the page cannot tell the owner which side to judge.
- "Did anything get worse?" takes no or yes. Yes shows the marks panel of a scene. Choose the side where it looks worse, then mark the body part as on a scene: `M`, a click on the part, and an optional word and note. Each mark names its side.

"Save the answer" appends the answer to the review store. It is disabled while the answer is incomplete, and the line under it says what is missing. "Yes, something got worse" needs a mark, and "no" needs every mark taken back.

The sides get their names once the store holds the answer: each heading then says "before the fix" or "after the fix" with the commit of its run, and "Your answer" reads the sides back into the recordings. An answer "gone" on the side that turned out to show the recording before the fix says so: the fix did not remove the fault.

"Take back the answer" appends a retraction, as "Take back" does for a mark, and the questions return. The sides stay named, so the next answer is saved as given with the names shown, and `pnpm lab:motion3d review answers` reports it as such. While an answer stands, its marks cannot change.

`fix-review.test.ts` covers the headings, the statement of the fault, which answers are complete, and the sentences of a saved answer.

### Bullet beside the secondary solver

Until the app moves hair and cloth with the [secondary solver](../../docs/ai/context/glossary.md#secondary-solver), the site shows it only when the address asks:

| Address | What it shows |
| --- | --- |
| `/?secondary#<scene id>` | The scene's generated recording twice: hair and cloth on Bullet, headed "Bullet", and on the secondary solver, headed "Secondary solver" with its hang setting. The reference is not shown. |
| `/?secondary&hang=<degrees>#<scene id>` | The same, with another hang setting: how far gravity may bend a joint at rest, 0 to 30 degrees, 8 by default. A value outside the range takes the nearer end. |
| `/?secondary#<fix review id>` | The fix review with hair and cloth on the secondary solver on both sides. The headings name no backend, so the sides stay unnamed until the answer. |

Without `secondary`, every side runs Bullet, as the app does. The pose recording holds no bone that physics owns, so each side's player runs its own physics, and the option decides which. `MotionPlayer.load` takes the backend as its fourth argument.

The two backends treat a pose alike but for two things. A late frame gives Bullet at most two of its steps, as the app's frame pipeline does, while the solver takes the whole step and caps its own substeps. A jump keeps the shape of Bullet's hair and cloth, as [How a side plays](#how-a-side-plays) says, while the solver's reset puts them at their drawn pose on the new pose, so a jump to one time always shows the same solver pose. A step forward of up to 0.05 s, such as a frame step, plays on under either backend.

### Replaying captured runs

A scene and a fix review simulate hair and cloth in the page, with the solver of the checkout that serves it. A replay shows what each run's own physics did instead. Capture two runs of one recipe with [`qa:motion3d capture`](../../packages/qa-tools/README.md#simulated-capture), for example at two hang settings or at two commits, and add them:

```bash
pnpm qa:motion3d capture --model "/models/rig.pmx" --scenario walk --seed 1 --seconds 20 --warmup 10 --solver secondary --hang 0 --out .temp/qa/walk-hang0
pnpm qa:motion3d capture --model "/models/rig.pmx" --scenario walk --seed 1 --seconds 20 --warmup 10 --solver secondary --hang 30 --out .temp/qa/walk-hang30
pnpm -F @proj-airi/motion-review replay .temp/qa/walk-hang0 .temp/qa/walk-hang30
```

`replay` copies both runs' pose recordings and captures into a directory of its own, the first run as side A on the left, and the same two runs again give the replay already made, or an error when that replay was damaged since. It refuses, and writes nothing, when a run has no capture, a capture is cut short, changed since it was sealed or belongs to another pose recording, or the two runs differ in model, recipe, clock or body motion before physics. The commit and the physics may differ: that is what the replay shows. So may the faults [`qa:motion3d run --secondary-fault`](../../packages/qa-tools/README.md#movement) wrote into a run's skeleton after physics, so a faulted run plays beside its clean control and shows the fault. The server checks the whole replay from the bytes it reads for each listing and each file it serves, including that the files are the ones the replay's id hashes, so one id never serves two replays; it lists a replay that no longer holds together with the reason and serves nothing of it. The page checks the headers it receives against each other and against the listing, so a replay changed while its files load is refused too. A replay directory that cannot be read shows a warning and leaves the scenes and fix reviews as they are. Without an item in the address, the newest scene or fix review opens, and a replay only when there is nothing else.

The replay appears in the page's list as "Replay", with its scenario and the physics of each side. Each heading names the physics and its hang setting, then the commit of the run, so a replay is never blind. A side with injected faults reads "Injected fault" first and names them after its commit. A line over the sides names the production stages the headless runs left out, such as surface morphs, once when both runs left out the same and per side otherwise.

Each side plays its run's final skeleton and simulates nothing: `MotionPlayer.load` takes the capture as a `recorded` backend, and its Worker loads the model without physics. The pose recording gives the mesh's own pose, and the capture every bone. Every frame shows the skeleton its run ended that frame with, so a seek, a step back and a loop wrap show what playing through to that frame shows. The clock starts at the run's first frame, so the warm-up plays too. The transport, the linked camera, the follow, slow motion, frame steps and the hidden parts work as in a scene, except that a hidden part is held at once rather than eased in, so the held pose too never depends on how a frame was reached. A hidden part's hair and cloth keep their captured pose relative to the held bones. `recorded-replay.test.ts` covers the player, `replays.test.ts` the replay directory and its routes, and `sides.test.ts` the headings.

### Inspecting the rig behind a crossing

A replay can show why an arm passed through a garment. Give a side the `qa:motion3d run --secondary-report` report of the same recipe, run at the same clean commit as its capture:

```bash
pnpm qa:motion3d run --model "/models/rig.pmx" --scenario speak --seed 3 --seconds 40 --warmup 10 --solver secondary --secondary-report --out .temp/qa/speak-report
pnpm -F @proj-airi/motion-review replay .temp/qa/speak-capture .temp/qa/speak-hang0 --report-a .temp/qa/speak-report/secondary-report.json
```

`replay` also takes a `secondary-report.json` that lies in a capture run's own directory. It reads the current QA report version. The frame counts and rate must match the capture, and each crossing must lie inside the scored frames. It keeps a report only when it measures the captured run: the pose recording beside the capture is the one the report hashed, and the performer digest, the model, the recipe, the solver, the default hang and the clean commit agree. Otherwise it refuses and writes nothing. The report joins the replay's id, so a stored report that changes or goes missing makes the replay unplayable, as a changed capture does. A side's heading lists it as measured.

"Inspect the rig" under a replay reads each side's physics rig once, as the secondary solver reads it: the arm collision setup that `prepareMMDSecondaryMotion` runs before physics runs on a copy of the rigid bodies, and the drawn model is left as it is. The overlay draws six layers over the recorded pose, each switched on and off on its own:

| Layer | What it shows |
| --- | --- |
| Bones | Every bone, joined to its parent |
| Constraints | The solver's links between chains: sideways joints and quad diagonals, between the particles their bones carry |
| Colliders | The bone-following bodies the solver collides with; arm colliders in orange |
| Samples | The solver's collision spheres on simulated bones and links |
| Inferred contacts | Samples deeper in a collider than they rest: red where the pair is disabled, so nothing pushes them out; amber for an allowed pair |
| Measured crossings | The triangles the report found an arm's centreline crossing at this frame, skinned on the CPU with the weights the measure used, each with a marker at its centre and drawn over the samples |

Measured and inferred evidence never share a colour. The measured layer is the report's reading of the deformed mesh: the arm centreline crossings of its `armGarment` section. It does not draw the report's `surface` crossings yet. The inferred layer places the solver's colliders and samples from the recorded skeleton, so its depths are those of the rig's shapes, not of the mesh. With every layer off, a side draws exactly what it drew before; the overlay joins the side's scene only while the inspector is open and a layer is on. Closing the inspector also ends its camera focus. A hidden part changes the pose the report measured, so its crossings are left out while a part is hidden. The overlay is built from each posed bone's world matrix, so it moves with root motion, the shared camera and every seek and step as the model does.

The panel lists, per side and frame, the measured crossings with their interval and its peak depth, and the inferred contacts with their depth beyond rest and rest allowance. A frame without a crossing says whether the report measured it: a report can lack the contact measure, and the warm-up is never measured. A disabled contact names the body of its sample that rejects the collider; a shared link sample meets only the colliders both its bodies allow. "Rig of" on a crossing selects the simulated body whose bone weighs most on the crossed triangle, so a reviewer can follow a crossing from the visible triangle to the rig. A selected body shows its role, garment or sleeve, mass, collision group and mask, joint group, the colliders its samples may touch with their rest allowances, the link samples it shares, and its findings. "Focus the camera" follows its bone, and the frame buttons and the position bar move through a crossing frame by frame. "Longest crossings of the run" goes to the start of each report case's longest interval.

The rig's findings:

- A disabled arm pair: an arm collider that a sampled body never meets, with both bodies' groups and masks and what the rig shows about it. `pinched`: the body model counts the resting arm inside the garment. `own-sleeve`: the body hangs from the same arm, as a sleeve or an ornament does, so the overlap is likely intended. `empty-mask`: the body meets no collider at all. `unexplained`: the author's masks keep a free-swinging garment from the arm, which may be a missed contact or intended. A body on no garment that does not hang from the arm is `unclassified`. None of these settles the author's intent.
- A sample gap: two neighbouring samples on a bone or a link that leave part of the line uncovered.
- A body outside a chain: no joint, a held bone or no valid bone. "Find a body" lists these and the bodies with a flagged mass ratio, beside the garments, sleeves and arm colliders.
- A mass ratio above 10 across a hang joint or a link, with the masses the solver uses. The factor is a diagnostic, not a calibrated limit.

A side that ran Bullet is read the same way and says so: its rig and inferred contacts describe the secondary solver's rules, not Bullet's. `rig-inspection.test.ts` covers the findings and contacts on a hand-built rig, `rig-inspection-rig.test.ts` checks against a real rig (with `AIRI_QA_MMD_MODEL`) that the inspector reads the pairs the solver reads and leaves the drawn model unchanged, and `replays.test.ts` the report binding.

### Worst moments and their package

A replay side with a secondary report lists its worst moments under the sides, ranked from the report worst first within each kind: the deepest and the longest crossing of the deformed surface and of an arm's centreline, one-frame spikes, turns past a joint's limit, jitter in the still end of a turn's hold, slow recovery after a turn, the narrowest skirt, and tips that stopped following their anchor. "Go" pauses at the worst frame and loops a second either side of it, or the whole interval when it lasts at most five seconds. Each side also offers an ordinary window, three seconds as far as the run allows from every ranked peak, to compare with. A side without a report says its moments are unmeasured, and a report that is missing a reading says it is incomplete and passes nothing. A reading the report holds without a time, such as swing-backs in a run with no turn, is listed as untimed. Faults that `qa:motion3d run --inject-fault` wrote into the report's own measure are listed apart and labelled injected: the footage is the run's, so it does not show them. Such a report's other hair and cloth readings read the faulted copy too, so they count as detector checks. A fault the measure found no episode of is marked as not found: a frozen tip reads only while it holds still against its chain's anchor, so a freeze needs the chain's top bone, the one hanging from the anchor.

The address opens a replay at a moment: `#<replay id>@<run frame>` pauses there, and `#<replay id>@<run frame>/<from>-<to>` also loops run frames `from` to `to`. Run frames count the warm-up.

`worst` writes a local evidence package of replays that each pair a baseline run with a candidate run of one recipe:

```bash
AIRI_MOTION_REVIEW_MODELS=/home/user/models pnpm qa:display run --name worst -- pnpm -F @proj-airi/motion-review worst <replay id>... --out <new directory> [--baseline a|b] [--perf <file>]... [--clips <n>] [--video-hz <n>]
```

Side A is the baseline unless `--baseline b`. The comparison marks a hold that ends before settling as “never settles”. Hair and cloth spikes share one ranking, as do frozen tips. For each replay the package keeps every ranked moment of both sides, so a baseline failure stays when the candidate's worst moves. Each moment says whether the other side has the same kind and part within half a second (both), elsewhere (moved), not among its worst, or is unmeasured. A detector-check moment is compared with nothing, and a movement moment facing a detector-check side counts as facing an unmeasured one. In the table of worst values and totals, a side without a report, or whose report does not parse or lists the row's reading as missing, reads unmeasured; a value such a reading still holds, as from a measure that stopped short of the scored frames, is marked incomplete; a movement row of a detector-check report reads detector check, and none means the report found no such moment. The package holds:

| File | What it is | Share |
| --- | --- | --- |
| `summary.md` | Per replay: status and what is missing, the stages the headless runs left out, the worst value of each kind and the whole-run totals of both sides, every moment with its frames, address and clips, the ordinary window, and the commands that reproduce the runs | Attach after review: it names commits, replay ids and the model by hash, and no local path |
| `manifest.json` | `motion-review-worst-package` v1: the same cases as data, every file with its SHA-256, and where the replays lie | Local |
| `perf/` | One numbered folder per `--perf` file, in argument order. The summary identifies each file by number and hash | Local |
| `clips/<replay>/` | With `--clips n`: the top `n` moments of each kind on each side and the ordinary window, rendered on the textured model | Attach after review |

`--clips` serves the built page (`pnpm -F @proj-airi/motion-review build`) on a free local port and drives it in headless Chromium, one recorded frame at a time, so a slow renderer gives the same frames as a fast one. Each moment gets `real-time.mp4`, its window at real speed with every frame at `--video-hz` (30 by default) counted from the peak, so a one-frame spike is always shown; `frame-by-frame.mp4`, the peak and up to 15 recorded frames on either side at 10 frames per second; and the peak as a still. Both sides and the transport row are in every picture; the row shows the run frame and run time, warm-up included, where the summary gives scored time. On Linux, Chromium draws through ANGLE on Vulkan, about 0.3 s per frame of a heavy model on a desktop GPU; without a GPU it falls back to SwiftShader at several seconds per frame. The package records the renderer.

The exit code is 0 when every case is complete, 1 when one is incomplete, and 2 on a refusal. Never commit a package, a capture or a model.

### How a side plays

`MotionPlayer` in `src/player/motion-player.ts` has two calls. `load` takes a model and a recording. `pose(t, hidden)` sets the model to motion time `t`, holds the hidden body parts still and steps its physics. The player derives everything else from what it is given. No pose takes longer than one physics step, so the picture never waits for hair and cloth:

- A time a little after the last one plays on, with physics stepped by the difference.
- The same time and the same hidden parts again change nothing, so a pause freezes hair and cloth.
- Anything else is a jump: a step back, a step forward of more than 0.05 s, which is the longest step the page's clock takes while it plays, a loop wrap, the first pose, or other hidden parts while the time stands still. The model takes the new pose at once, and the physics bodies move with it: each bone that physics owns keeps its pose relative to its parent, and every body is put on its bone without speed. So hair and cloth keep the shape they had and go on from there when the scene plays.

Hair and cloth are therefore not exact right after a jump: they have lost their speed, and their shape is the one of the time left behind. In the QA model's walk they catch up within about a second and a half of playing. The body's pose is exact at once.

A jump asks physics three things, in this order: a reset before the model moves, a reset after, and one fixed step of 1/65 s. Each guards against a fault measured on the QA model:

- With one reset after the move, Ammo sweeps the bounds of every body that is still dynamic from its old place to its new one. After a seek across the walk's turn every body then overlaps every other, and Ammo aborts with "OOM". The first reset moves nothing and makes the bodies kinematic.
- A reset holds every body for the next physics update only. In slow motion an update is shorter than Ammo's fixed step and can run no step at all. The bodies are then released while Ammo still has their old place, and the next step throws hair by the length of the jump. The fixed step uses up the hold at once.

Physics of a heavy model takes most of a frame, so each side runs its player in a Web Worker on a copy of the model without textures (`RemoteMotionPlayer`). The page puts the poses on the drawn models once every side has answered, so the sides are never drawn at two times. Every side gets the same time and the same hidden parts in the same turn, so a jump treats the sides alike. The page starts the pose of a seek or a frame step at the input and does not wait for the next drawn frame, and it does the same for a hide toggle on a paused scene. A hide toggle on a playing scene waits for that frame, because the part eases over the motion time the frame passes.

A recording's warm-up frames are not played. A reference with a longer or shorter warm-up starts its scored part together with the recording's.

### Hiding a body part

"Hide the motion of" holds a body part still on every side, so a fault in one part no longer covers the rest. Several parts can be hidden at once. A hidden part's button shows it again, and "Show all" shows every part. The model keeps its whole mesh: each bone of a hidden part keeps one local rotation and position, and the part still moves with what it hangs from. A head held still rides on a trunk that walks.

The pose a hidden part holds is its mean pose in the generated recording, over the scored frames, and every side holds that same pose. In a fix review it is the mean pose in the recording before the fix, on both sides. The server computes it, so the page does not learn which side that recording is on. A bone's mean position is the mean of its positions. Its mean rotation is the rotation nearest to the rotations of all frames: the unit quaternion with the largest sum of squared dot products with theirs, which is the main eigenvector of the sum of their outer products (Markley and others, "Averaging Quaternions", 2007). A quaternion and its negative count as the one rotation they are. `meanPose` in `src/player/mean-pose.ts` computes it, and `load` takes it as a third argument.

`bodyPartBones` in `src/player/body-part-bones.ts` decides which bones a part owns on any MMD rig:

| Part | Starts at |
| --- | --- |
| Head | 首, 頭 |
| Neck and shoulders | 首, 左肩P, 左肩, 右肩P, 右肩 |
| Trunk | 上半身 |
| Hips | 下半身, and the position of センター and グルーブ |
| Left arm, right arm | 左腕, 右腕 |
| Left hand, right hand | 左手首, 右手首 |
| Left leg, right leg | 左足, 右足 |
| Feet | 左足首, 右足首 |

A part owns the bones it starts at and every bone that hangs from one of them, down to the next part's start. So the twist bones hold with the arm, the fingers with the hand, and the eyes with the head. A bone that follows another through a grant belongs with the bone it follows, wherever it hangs: the D copies of the leg bones, and a model's own helpers, such as a shoulder corrective that follows the upper arm. The neck holds with the head and with the shoulders. センター and グルーブ carry the whole body, and their rotation is the way the body faces, so the hips hold their position only.

Hair and cloth stay with physics. A bone physics moves is never held, and it swings from the held bones as it would in the app. While the scene plays, a part that is hidden or shown eases into its held pose, or back out of it, over 0.2 s of motion time, and physics carries on from where it is: the bones that hair and cloth hang from do not snap. While the scene is paused there is no time to ease over, so the part holds at once and the physics bodies move with it, as on a jump.

A held part ignores what the recording did to keep the body together. With the hips or a leg hidden, the feet no longer stay on the floor.

### Following a body part

"Follow up close" under the player frames the head, the left hand, the right hand or the feet on every side, at a size where the part can be judged, and keeps it there while it moves: in a scene, in a fix review on both unnamed sides, and in the word help. "Whole body" goes back to the view the judge had before the follow began, and "Reset the view" while following goes back to the part's first view. Drag and scroll still turn and zoom. The follow changes nothing in the review store, and marks are made on the body-part grid as before.

Each side follows the middle of the part's bones on its own model: the wrist and the fingers for a hand, the neck, the head and the eyes for the head, both ankles and the toes for the feet. A part owns the same bones as in [Hiding a body part](#hiding-a-body-part); `findPartBones` in `src/player/motion-player.ts` groups them for both. A part's first view spans a share of the model's height (a fifth for a hand, so 4 units on a 20-unit rig) and looks from her front towards the part's own side, so her body does not hide a hand; `FOLLOW_VIEWS` in `src/page/follow.ts` holds them. The camera never takes a rotation of the part: a turn of the palm stays a turn of the palm.

What the camera smooths, and by how much:

- The point rides with the hips over the floor exactly, as the whole-body view rides with the model, so the walk's speed adds no lag.
- The part's offset from the hips is smoothed over 0.06 s of motion time: each pose moves the point `1 - e^(-dt / 0.06)` of the way to the part. A one-frame spike at 60 frames per second moves the camera by a quarter of the spike, so three quarters of it show as the part moving on screen, and the body around the part moves by the whole spike against it. A steady swing of 8 units per second leaves the part under half a unit from the middle.
- The smoothing runs on motion time, so a pause holds the camera and slow motion smooths as real time does. A jump of the pose, as the player defines one, puts the point on the part at once: a seek, a frame step back, a loop wrap, and a part hidden or shown on a paused scene. The follow never lags a jump.
- The view turns with her facing: the hips' yaw averaged over one second centred on the frame, read from the recording, as `lab:motion3d clip --focus` turns its views. The twist of each step cancels over a stride, so the angle to her front holds steady.

A hidden part holds still and is not followed: hiding the followed part goes back to the whole body, and a hidden part's follow button is disabled. `follow.test.ts` covers the followed point, the first view and the facing.

### Server routes

The page and the server talk over plain HTTP.

| Route | Answer |
| --- | --- |
| `GET /api/state` | The judge's label |
| `GET /api/scenes` | Every scene with its marks and ratings, as `ReviewStore.scenes()` lists them |
| `POST /api/scenes/<id>/entries` | Appends the mark, the rating or the retraction in the JSON body, and answers with the scene as the store then lists it. The server sets the entry's `at`. It answers 400 for what the store refuses and 415 for a body that is not `application/json` |
| `GET /api/scenes/<id>/files/<name>` | One of a scene's four recording files |
| `GET /api/fix-reviews` | Every fix review with its fault, its marks and its answer. It says which recording each side shows only once an answer has been saved |
| `POST /api/fix-reviews/<id>/entries` | Appends the mark with its side, the retraction, the answer or the answer's retraction in the JSON body, and answers with the fix review as it is then listed. The answers 400 and 415 are those of a scene's entries |
| `GET /api/fix-reviews/<id>/files/<side>.pose.json` and `.pose.bin` | The recording that the `left` or the `right` side shows |
| `GET /api/fix-reviews/<id>/held-pose` | The pose a hidden part holds in a fix review: the mean pose of the recording before the fix, as 32-bit floats |
| `GET /api/examples` | Every word example, as `ReviewStore.examples()` lists them. Examples are never listed as scenes and take no entries |
| `GET /api/examples/<id>/files/<broken or unbroken>.pose.json` and `.pose.bin` | A word example's recording of the broken run or of the unbroken run |
| `GET /api/replays` | Every replay with the commit, physics and hang of each side, or with the reason it cannot play |
| `GET /api/replays/<id>/files/<a or b>.<file>` | One side's `pose.json`, `pose.bin`, `simulated.json` or `simulated.bin`, or its `secondary-report.json` when it has one |
| `GET /api/models/<hash>` | The name of the model file with that hash, or 404 |
| `GET /models/<hash>/<path>` | A file in that model's folder |

The server holds no list of scenes or fix reviews. Every request reads the store, so an item made while the site runs appears on the next reload.

The server keeps the names of a fix review's sides from the page until the store holds an answer. It serves the recordings by side and works out the held pose itself, and `fixReviewView` in `src/fix-review-view.ts` leaves the runs and their commits out of the listing until then. The page gets the names in the server's answer to the saved answer, so it cannot show them earlier. Each recording's header is served without the commit and the dirty flag of its run, which the page does not read; the store keeps the full header, and `review answers` reads it there. What is left in the browser takes work to read: the held pose matches the mean pose of one of the two recordings, and the two recordings may differ in length.

### Development

```bash
pnpm -F @proj-airi/motion-review serve   # the server alone, without a build
pnpm -F @proj-airi/motion-review dev     # the page with hot reload; it sends /api and /models to the server
```

The tests cover the server's routes over `MemoryReviewStore`, what the page shows of a fix review, the clock, the loop, what a jump and a hide toggle ask of physics, the bones of each body part, the mean pose, the held pose of a hidden part, and the point and the view a follow takes. They draw nothing.

## When to use

- To watch a scene whole and compare generated motion with captured motion on the same model.
- To check hair and cloth as the app would move them, which a grey headless render cannot show.
- To ask the owner whether one fix removed the fault it answers, without telling them which recording is which.
- To compare the hair and cloth two builds or two physics settings produced for the same body motion, frame by frame.

## When not to use

- Do not use it to prove a change before landing. Motion checks gate; a person's review never does. See [Testing and QA](../../docs/ai/context/testing.md#motion-review).
- Do not use it to compare two runs that no fix and no issue connect. `pnpm lab:motion3d clip --compare` shows two runs of one scenario side by side.
- Do not serve it on a public network. It has no sign-in.
- Do not import it from product code.
