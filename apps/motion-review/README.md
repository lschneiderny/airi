# @proj-airi/motion-review

## Purpose

The motion review site plays a [scene](../../docs/ai/context/glossary.md#scene-review) for one judge on the local network. A Node server reads scenes from the review store, and a browser page shows the generated recording and its reference recording side by side on the model, with the model's real look and live hair and cloth physics.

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

The site has no sign-in. Anyone who can reach the address can read the scenes and the model files, so listen only on a network you trust.

### Keys

| Key | Action |
| --- | --- |
| `Space` | Play or pause |
| `,` and `.` | Pause and step one recorded frame back or forward |
| `[` and `]` | Slower or faster: 0.25, 0.5 or 1 times real time |
| `I` and `O` | Start or end the loop at the current time |
| `C` | Clear the loop |

Slow motion shows each recorded frame for longer. It does not blend frames.

### How a side plays

`MotionPlayer` in `src/player/motion-player.ts` has two calls. `load` takes a model and a recording. `pose(t)` sets the model to motion time `t` and steps its physics. The player derives everything else from the times it is given:

- A time a little after the last one plays on, with physics stepped by the difference.
- The same time again changes nothing, so a pause freezes hair and cloth.
- Any other time is a jump: a step back, a step forward of more than 0.05 s, which is the longest step the page's clock takes while it plays, a loop wrap, or the first pose. The player puts hair and cloth at rest, resets physics and replays the two seconds before the new time, unseen. Where the recording holds less, it holds the first frame for the missing part.

Physics of a heavy model takes most of a frame, so each side runs its player in a Web Worker on a copy of the model without textures (`RemoteMotionPlayer`). The page puts the poses on the drawn models once every side has answered, so the sides are never drawn at two times. A jump costs the time that two seconds of physics take; the page shows "Settling hair and cloth…" until both sides are ready.

A recording's warm-up frames are not played. They feed the replay before the first scored frame. A reference with a longer or shorter warm-up starts its scored part together with the recording's.

### Server routes

The page and the server talk over plain HTTP. Every route is a `GET`.

| Route | Answer |
| --- | --- |
| `/api/state` | The judge's label |
| `/api/scenes` | Every scene with its marks and ratings, as `ReviewStore.scenes()` lists them |
| `/api/scenes/<id>/files/<name>` | One of a scene's four recording files |
| `/api/models/<hash>` | The name of the model file with that hash, or 404 |
| `/models/<hash>/<path>` | A file in that model's folder |

The server holds no list of scenes. Every request reads the store, so a scene made while the site runs appears on the next reload.

### Development

```bash
pnpm -F @proj-airi/motion-review serve   # the server alone, without a build
pnpm -F @proj-airi/motion-review dev     # the page with hot reload; it sends /api and /models to the server
```

The tests cover the server's routes over `MemoryReviewStore`, the clock, the loop, and the physics reset rule. They draw nothing.

## When to use

- To watch a scene whole and compare generated motion with captured motion on the same model.
- To check hair and cloth as the app would move them, which a grey headless render cannot show.

## When not to use

- Do not use it to prove a change before landing. Motion checks gate; a person's review never does. See [Testing and QA](../../docs/ai/context/testing.md#motion-review).
- Do not use it to judge blind pairs of two runs. `pnpm lab:motion3d review serve` does that.
- Do not serve it on a public network. It has no sign-in.
- Do not import it from product code.
