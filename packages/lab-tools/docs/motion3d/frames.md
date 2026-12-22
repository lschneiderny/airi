# Frames

Stills of the posed character of one stored run, for visual review.
Times are the trace's motion seconds;
`--hz` defaults to 30 (60 draws every frame).
`--around` opens one window per event: a marker by label prefix (`clip-claim`, `clip-release`, `clip` for both, `gesture-stroke`, `cue:nod`), any other event by kind (`touch`) or by its own name (`poke`).
Every bone the trace records is posed from the trace, so the frames are the reviewed run.
The bones the mesh is skinned to but the trace lacks (twist, D- and grant bones of a real PMX) are listed and posed from a re-run of the run's recipe through the product body at this checkout: its summary's scenario, seed, length and warm-up, and every knob its trace source recorded (`--acts off`, `--walk-style`, `--mood`, `--energy`, `--pep`), read back by the `qa:motion3d` run recipe.
A stored run whose recorded knobs cannot be read is refused with exit 2.
It prints that recipe as the `qa:motion3d run` arguments that reproduce it (`--scenario=walk --seed=1 --seconds=60 --warmup=10 --pep=0.5`, every valued flag in its `=` form), to repeat the run at another checkout, and stores them as `pose.rerun.argv` in `index.json`. The command refuses (exit 2) unless that re-run reproduces the stored trace (largest bone turn at most 0.001 deg) and the trace-posed bones match the re-run's own bones on the drawn frames (at most 0.01 deg).
Both numbers are printed and stored.
`--model` must hash to the run's `rig.assetSha256`. The skinning runs on the CPU with flat shading, orthographic at one scale per command (set from the bind pose), each frame centred on its hips.
Neither view is mirrored: front shows her left on the image right, side is seen from her left with her front on the image left.
`--focus` draws a close-up instead: each frame is centred on that traced bone (`leftHand`, `rightIndexProximal`, ...), `--span` model units across (default 3, a hand and its wrist on a rig about 20 units tall) in a 400 by 400 image.
A close-up's views turn with her facing, the root yaw averaged over 1 s so they do not swing with the pelvis twist of each step, and its side view looks from the bone's own side (her right for a right-side bone, her front then on the image right), so her body does not hide the hand.
Without `--focus` the output is what it was.
Output: `<out>/<window>/<time>-<view>.png`, a contact sheet `sheet-<view>.png` per window with the time, frame, chosen channels and the events within half a step printed under each frame, and `index.json` (run, commit, model hash, pose source and re-run comparison, and per frame its time, files, channel values and events).
Channels: the trace's (`speaking`, `voiceLevel`, `gaitWeight`, ...) and, from `summary.json` on scored frames, `owned.<group>` (clip ownership) and `activation.<left|right>` (gesture-layer weight); the default is `speaking,owned.rightArm,activation.left,activation.right`.

**Use it for:** Looking at the moments a report does not see, for example a `gesture-under-clip` run's claim, poke and release (`--around clip --before 0.2 --after 2.5`, `--around poke --before 0.2 --after 1 --hz 60`).
Reviewing a hand, wrist or finger in a run with `--focus leftHand` or `--focus rightHand`: in the whole-body view a hand is a few pixels.
Without `--before` and `--after`, `--around` draws 2 s before and 4 s after each event.

**Use another tool for:** Judging the face, textures, hair or cloth, or timing: the frames show no face, morphs, textures or materials; bones the rig profile marks physics-owned (most hair and cloth) keep their bind pose relative to their parent bone, and other untraced bones follow the re-run, its physics included, so hair and cloth are not judged here; there is no lip-sync; and the time is motion time, not real-app timing.
