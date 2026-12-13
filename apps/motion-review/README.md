# @proj-airi/motion-review

## Purpose

The motion review site plays a [scene](../../docs/ai/context/glossary.md#scene-review) for one judge on the local network. A Node server reads scenes from the review store, and a browser page shows the generated recording and its reference recording side by side on the model, with the model's real look and live hair and cloth physics. Beside the scene, the judge [marks](../../docs/ai/context/glossary.md#mark) what looks wrong and gives the scene a [rating](../../docs/ai/context/glossary.md#rating).

The site also plays a [fix review](../../docs/ai/context/glossary.md#fix-review): the recordings before and after one fix on two sides without names, beside the fault the fix answers and two questions about it. See [Reviewing a fix](#reviewing-a-fix).

Hair and cloth move on the [secondary solver](../../docs/ai/context/glossary.md#secondary-solver), as in the app. `?hang=<degrees>` in the address sets its hang setting; see [Hang setting](#hang-setting).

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

Each of these is appended to the review store at once, and the store changes nothing it holds. A word, a note and "Put back" append the mark again, and "Take back" appends a retraction. The [lab-tools README](../../packages/lab-tools/README.md#scenes) describes how the store reads them. `marking.test.ts` covers how the page groups and orders marks.

### What the words mean

"What the words mean" in the page's header opens the word help over the scene or the fix review. It lists the eight mark words, each with one plain sentence, and plays the chosen word's [example](../../docs/ai/context/glossary.md#word-example): a run with one thing broken on purpose so the fault is plain, headed "Broken on purpose", beside the same run unbroken, headed "Unbroken". The line over the sides says what was broken. The example plays with the same player, keys and hide toggles as a scene, and takes no marks or rating.

The scene or the fix review behind the help stays open and pauses. Its time, its loop, a marked moment and a note being typed are kept, and none of its keys work while the help is shown. "Back to the review", `Esc` or the header button again close the help.

Build the examples into the store the site reads with `pnpm lab:motion3d review examples --model <pmx> --store <motion-review directory>`; the [lab-tools README](../../packages/lab-tools/README.md#word-examples) describes the command and what each example breaks. When the store holds no example of a word, the help says how to build them and still shows the words and their sentences. The help shows the latest example of each word. `word-examples.test.ts` covers which example a word shows and the names of the sides.

### Reviewing a fix

Make a fix review from the run before the fix, the run after it and the issue the fix answers:

```bash
pnpm lab:motion3d review fix <run before the fix> <run after the fix> --issue <number> --fault "<the owner's words>"
```

The [lab-tools README](../../packages/lab-tools/README.md#fix-reviews) describes the command, what it refuses and what the store keeps. The fix review appears in the page's list as "Fix review", with its scenario and its issue.

The two recordings play on a side called "Left" and a side called "Right". A hash of the recordings decided which side shows the recording before the fix when the fix review was made, and the page does not know it. Beside the sides, the page states the fault the fix answers in the owner's own words as far as the store has them: the words given with `--fault`, or else the marks on the issue's body part that the issue cites, with their word and note. The issue's title follows.

The page asks two questions:

- "Is the fault gone?" takes yes, partly or no. Yes and partly also take the side on which it is gone, because the page cannot tell the owner which side to judge.
- "Did anything get worse?" takes no or yes. Yes shows the marks panel of a scene. Choose the side where it looks worse, then mark the body part as on a scene: `M`, a click on the part, and an optional word and note. Each mark names its side.

"Save the answer" appends the answer to the review store. It is disabled while the answer is incomplete, and the line under it says what is missing. "Yes, something got worse" needs a mark, and "no" needs every mark taken back.

The sides get their names once the store holds the answer: each heading then says "before the fix" or "after the fix" with the commit of its run, and "Your answer" reads the sides back into the recordings. An answer "gone" on the side that turned out to show the recording before the fix says so: the fix did not remove the fault.

"Take back the answer" appends a retraction, as "Take back" does for a mark, and the questions return. The sides stay named, so the next answer is saved as given with the names shown, and `pnpm lab:motion3d review answers` reports it as such. While an answer stands, its marks cannot change.

`fix-review.test.ts` covers the headings, the statement of the fault, which answers are complete, and the sentences of a saved answer.

### Hang setting

Every side moves hair and cloth with the secondary solver at its default hang of 8 degrees: how far gravity may bend a joint at rest. `/?hang=<degrees>#<scene or fix review id>` plays every side at another hang, 0 to 30 degrees; a value outside the range takes the nearer end. The pose recording holds no bone that physics owns, so each side's player runs its own physics. The headings name no hang, so a fix review's sides stay unnamed until the answer.

Bullet left the site with the cutover of [issue 216](https://github.com/lschneiderny/airi/issues/216). To see Bullet beside the solver, run the site in a worktree at `b7c8be394`, a commit on `main` that still runs Bullet, and open `/?secondary#<scene id>` there.

### How a side plays

`MotionPlayer` in `src/player/motion-player.ts` has two calls. `load` takes a model and a recording. `pose(t, hidden)` sets the model to motion time `t`, holds the hidden body parts still and steps its physics. The player derives everything else from what it is given. A pose steps physics by at most 0.05 s, and the solver caps its own substeps, so the picture never waits long for hair and cloth:

- A time a little after the last one plays on, with physics stepped by the difference.
- The same time and the same hidden parts again change nothing, so a pause freezes hair and cloth.
- Anything else is a jump: a step back, a step forward of more than 0.05 s, which is the longest step the page's clock takes while it plays, a loop wrap, the first pose, or other hidden parts while the time stands still. The model takes the new pose at once, and physics resets on it without a step: hair and cloth take their drawn pose on the new pose, so a jump to one time always shows the same pose.

Hair and cloth are therefore not exact right after a jump: they start from rest. The body's pose is exact at once.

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

## When not to use

- Do not use it to prove a change before landing. Motion checks gate; a person's review never does. See [Testing and QA](../../docs/ai/context/testing.md#motion-review).
- Do not use it to compare two runs that no fix and no issue connect. `pnpm lab:motion3d clip --compare` shows two runs of one scenario side by side.
- Do not serve it on a public network. It has no sign-in.
- Do not import it from product code.
