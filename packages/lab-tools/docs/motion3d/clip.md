# Clip

A clip to watch: the `frames` renderer's posed mesh at playback rate (`--hz`, default 30, plays in real time), encoded to one file by a system `ffmpeg`. Without `ffmpeg` on PATH, or without the encoder the extension needs (`.mp4` the first of libopenh264, libx264 and h264_videotoolbox it has, `.webm` libvpx-vp9, `.webp` libwebp_anim, `.gif` gif), it refuses with exit 2;
`frames` still writes stills.
No selection draws the whole scored run;
`--around` uses the `frames` matching on the first run's events, `--match` picks the n-th match (default 1), `--before`/`--after` default to 2 s and 4 s.
Burned in per run: its name (RUN for one run; for two, what `--labels` names the sides, or RUN A and RUN B), commit (`+dirty`), scenario, seed, motion time and frame, the knobs the run's recipe held, in recipe order (`acts off`, the walk style's changed keys, the mood and energy, each replaced by the scenario's latest `mood:` and `energy:` cue, and a pep above 0), the events of the last second; a footer states the pose source and the limits.
`--compare` draws a second run of the same scenario on the same model to the right, at the same motion times (a shorter run freezes on its last frame, marked `(ended)`); a different scenario or rig hash is refused.
`--labels <left>,<right>` names the two sides in their headers and in `<out>.json`, for example `--labels before,after` for a change's base and tip, or `--labels generated,reference`. Without it the sides read RUN A and RUN B, which say nothing about which is newer or better: the two runs can be a base and a tip, or a walk and its reference.
`--camera` says what each whole-body panel is centred on.
`hips` (default) centres it on the hips at every frame, so a clip shows each part against the hips and cannot show the hips' own travel, or a trunk and a head that ride them forward and back.
`progress` centres it on the body's average progress: the hips' place averaged over one stride centred on the frame (the run's median time between one foot's heel strikes within a walk; one second for a run without one), narrowed toward each end of the run.
The hips then move in the panel as they run ahead of the walk and fall behind it, and through a start, a stop or a turn the body drifts off the centre and back.
The footer and `<out>.json` name this camera and the stride.
`still` centres it on the hips' average place over the clip and does not move, for a body that does not travel: a stand's hips then move over the feet as she shifts her weight, where the other two cameras slide the feet under the hips.
Neither goes with `--focus`.
`--focus` and `--span` draw `frames`' close-up in 400 by 400 panels, each run centred on its own bone and turned with its own facing, and the footer names the bone and span.
`--pose rerun` (default) inherits `frames`' re-run and its refusal: the re-run at this checkout must reproduce the stored trace.
A run from another commit cannot be re-run here, so `--pose trace` poses both runs from their traces only: traced bones exactly, PMX append (grant) children of a posed bone by their append ratio (the leg D-bones follow the legs), and every other untraced skinned bone (twist bones without a traced driver, physics and accessory bones) at its bind pose relative to its parent; the command lists those bones.
An untraced root-level bone (`全ての親`, `センター`) moves by the translation the hips took from their bind position to the trace's root position, so the upper body that hangs from it follows her when she walks off the stage origin.
On the first rig 12 append bones are posed this way and 46 skinned bones are not (twist bones, hair and accessory bones); the measured cost is in the clip evidence.
Writes `<out>.json` (runs, commits, pose source, unposed bones, re-run report with the reproducing arguments as `rerun.argv`, size); a re-run prints those arguments as `frames` does.
What a clip is: the posed mesh drawn by the QA renderer, flat grey, without the app's materials, face, lighting, physics-driven hair and cloth.
It shows body motion; it is not how she looks in the app.
Exit 0 written, 1 ffmpeg failed, 2 usage or refusal, 130 interrupted.
