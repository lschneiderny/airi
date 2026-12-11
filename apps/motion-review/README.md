# @proj-airi/motion-review

## Purpose

The motion review site plays a [scene](../../docs/ai/context/glossary.md#scene-review) for one judge on the local network. A Node server reads scenes from the review store, and a browser page shows the generated recording and its reference recording side by side on the model, with the model's real look and live hair and cloth physics. Beside the scene, the judge [marks](../../docs/ai/context/glossary.md#mark) what looks wrong and gives the scene a [rating](../../docs/ai/context/glossary.md#rating).

Both sides follow one clock and one camera. Turning or zooming one side turns the other, and the camera follows each model across the floor, so a walk stays in view.

## Usage

Make a scene from a headless run, then start the site from the repository root:

```bash
pnpm lab:motion3d review scene <run directory> --reference <reference run directory>
AIRI_MOTION_REVIEW_MODELS=/home/user/models pnpm -F @proj-airi/motion-review start
```

`start` builds the page and serves it with the scenes. It prints the address to open.

`scene` writes to this checkout's `.temp/qa/motion-review` unless `--store` names another `motion-review` directory. The site reads `AIRI_QA_STORE` when it is set. If `pnpm qa:setup store` has not linked `.temp/qa` into that store, the two differ and the new scene does not appear: pass one directory to both, as `--store <directory>` and `AIRI_QA_STORE=<directory>`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `AIRI_QA_STORE` | `.temp/qa/motion-review` of this checkout | A QA store root, or one `motion-review` directory. The repository's `.env.qa` may set it. |
| `AIRI_MOTION_REVIEW_MODELS` | none | The folders that hold the models, separated like `PATH`. |
| `AIRI_MOTION_REVIEW_PORT` | `5183` | The port to listen on. |
| `AIRI_MOTION_REVIEW_HOST` | `127.0.0.1` | The address to listen on. The default serves this machine only. Set the machine's address on the local network, for example `192.0.2.10`, to open the site from another device. |
| `AIRI_MOTION_REVIEW_JUDGE` | `owner` | The judge's label, shown on the page. |

A recording names its model by the hash of the model file. The server looks for a `.pmx` or `.pmd` file with that hash under the model folders and serves that file and the files beside it, so the model's textures must be in the model's folder or below it. No model is copied into the store.

The site has no sign-in. Anyone who can reach the address can read the scenes and the model files and can append marks and ratings, so listen only on a network you trust.

### Keys

| Key | Action |
| --- | --- |
| `Space` | Play or pause |
| `,` and `.` | Pause and step one recorded frame back or forward |
| `[` and `]` | Slower or faster: 0.25, 0.5 or 1 times real time |
| `I` and `O` | Start or end the loop at the current time |
| `C` | Clear the loop |
| `M` | Mark this moment; a click on a body part then makes the mark |
| `Esc` | Drop the marked moment before a part is clicked |

Slow motion shows each recorded frame for longer. It does not blend frames.

### Marks and the rating

Press `M` at the moment something looks wrong, then click the body part. Playback goes on. A click on a part without `M` marks the time of the click. A mark takes the motion time of the pose on screen, which is a frame or two behind the clock. The new mark opens in the list, where one of eight words and a note can be added; both are optional. A click on the time of a mark jumps to it, and clears a loop that does not hold that time.

"Take back" strikes a mark through and takes it out of the count. The store keeps it as taken back, so it stays struck through after a reload, and "Put back" returns it.

The list groups marks by review session. The first mark a browser tab makes on a scene starts a session, and a reload of the tab keeps it. "Start a new review" ends it, and "Continue" on the scene's latest review takes that one up again. The latest session is the scene's worst-first list.

A rating carries forward: the one that stands for the scenario and the model is the latest one, whichever recording it was given on. The rating control shows it when it was given on the recording on screen. Otherwise the control is empty and the line under it names the rating that stands and its recording, and any choice rates the recording on screen.

Each of these is appended to the review store at once, and the store changes nothing it holds. A word, a note and "Put back" append the mark again, and "Take back" appends a retraction. The [lab-tools README](../../packages/lab-tools/README.md#scenes) describes how the store reads them. `marking.test.ts` covers how the page groups and orders marks.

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

The pose a hidden part holds is its mean pose in the generated recording, over the scored frames, and every side holds that same pose. A bone's mean position is the mean of its positions. Its mean rotation is the rotation nearest to the rotations of all frames: the unit quaternion with the largest sum of squared dot products with theirs, which is the main eigenvector of the sum of their outer products (Markley and others, "Averaging Quaternions", 2007). A quaternion and its negative count as the one rotation they are. `meanPose` in `src/player/mean-pose.ts` computes it, and `load` takes it as a third argument.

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
| `GET /api/models/<hash>` | The name of the model file with that hash, or 404 |
| `GET /models/<hash>/<path>` | A file in that model's folder |

The server holds no list of scenes or fix reviews. Every request reads the store, so an item made while the site runs appears on the next reload.

The server keeps the names of a fix review's sides from the page until the store holds an answer. It serves the recordings by side and works out the held pose itself, and `fixReviewView` in `src/fix-review-view.ts` leaves the runs and their commits out of the listing until then. The page gets the names in the server's answer to the saved answer, so it cannot show them earlier.

### Development

```bash
pnpm -F @proj-airi/motion-review serve   # the server alone, without a build
pnpm -F @proj-airi/motion-review dev     # the page with hot reload; it sends /api and /models to the server
```

The tests cover the server's routes over `MemoryReviewStore`, the clock, the loop, what a jump and a hide toggle ask of physics, the bones of each body part, the mean pose, and the held pose of a hidden part. They draw nothing.

## When to use

- To watch a scene whole and compare generated motion with captured motion on the same model.
- To check hair and cloth as the app would move them, which a grey headless render cannot show.

## When not to use

- Do not use it to prove a change before landing. Motion checks gate; a person's review never does. See [Testing and QA](../../docs/ai/context/testing.md#motion-review).
- Do not use it to judge blind pairs of two runs. `pnpm lab:motion3d review serve` does that.
- Do not serve it on a public network. It has no sign-in.
- Do not import it from product code.
