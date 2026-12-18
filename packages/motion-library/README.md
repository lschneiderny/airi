# `@proj-airi/motion-library`

The curated offline motion library: humanoid tracks authored for this repository, their travel index, and the loader that validates them before a renderer uses them. The [curated motion library ADR](../../docs/ai/adr/2026-12-16-curated-motion-library.md) states what may enter it.

## What it holds

`library/manifest.json` lists every file with its provenance, permitted uses, attribution and content identity. `library/v1/tracks/*.json` are the tracks; `library/v1/travel-index.json` lists each travel track's role (`start`, `stride`, `stop` or `step`, a step from rest back to rest), stepping foot, distance, duration, the features it starts and ends with, and its turn: the most it may be turned and the window in which the turn is laid in. The validator requires the other foot to stay planted through that window, and a turn wider than 15 degrees to pivot on that foot's ball.

A track's rotations are local to the parent bone and relative to the T-pose rest, as on a normalized VRM humanoid. Library space is Y up, the character faces +Z, and +X is her left. Root travel is the hips position in leg lengths of the reference body in `src/skeleton.ts`, so a performer scales it by the rig's own leg length.

| Kind | Entries |
| --- | --- |
| Travel | `walk-start-*`, `walk-stride-*`, `walk-stride-lively-*`, `walk-stride-short-*`, `walk-stride-shorten-*` and `walk-stride-lengthen-*` (between the everyday and short strides), `walk-stop-*`, `walk-stop-short-*`, `walk-turn-*` (a stop that pivots 90 degrees on the braking foot's ball), `turn-step-*` (a 90-degree turn on the spot) and `step-*` (a short step from rest to rest), each on the left and right foot |
| Gesture | `wave-right`, `wave-left` (an arm raised beside the head with three beats of varied length and a trailing wrist), `wave-small-right`, `wave-small-left` (low, two beats, for while she walks), `nod`, `bow` (whole body: the hips fold and draw back over planted feet), `react-touch-right`, `react-touch-left` (a flinch from a touch on that arm) and `react-head-pat` |
| Speech | `beat-right`, `beat-left` (a hand stroke on a stress: the hips shift, the ribs follow, the hand cocks and strikes), `beat-small-right`, `beat-small-left` (a shorter, smaller stroke for weak stresses) and `beat-offer` (both hands, palms up, for the strongest) |
| Rest | `idle-breathe`, the loop the VRM stage idles on; `rest-weight-left` and `rest-weight-right`, contrapposto loops with the weight on one leg, which Natural moves between |

## Usage

```ts
import { loadMotionLibrary, loadMotionTrack, sampleTrack } from '@proj-airi/motion-library'

const { tracks, travel, rejected } = await loadMotionLibrary()
const wave = await loadMotionTrack('wave-right')
const pose = sampleTrack(wave, 0.6)
```

`loadMotionLibrary` validates every listed track and the travel index, leaves out what fails, and reports it in `rejected`. `loadMotionTrack` loads one track and throws `MotionLibraryError` when it fails. Each track is its own dynamic import, so a build emits one lazy chunk per track.

To add or change motion, edit the key poses in `authoring/` and run:

```bash
pnpm -F @proj-airi/motion-library bake
```

The bake refuses to write when an entry fails validation. `bake:check` reports whether the committed files match the keys. Do not edit files under `library/` by hand: the package test and `scripts/dev-tools/recorded-motion.test.ts` compare them with the bake and the manifest.

## When to use

- A 3D renderer or performer needs authored travel, gesture or rest motion with its contacts, phases and exits.
- Validating a track or travel index, or sampling a track's pose at a time.

## When not to use

- Clips a user imports stay local and go through the renderer's clip actions, never into this library.
- Capture data and research recordings never enter the library; fits and references read them offline in `packages/lab-tools`.
- Generated motion lives in `motion-driver-humanoid` and `motion-driver-natural`.
