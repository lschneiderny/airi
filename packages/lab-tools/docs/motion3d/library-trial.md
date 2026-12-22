# Library trial

Play the motion library's matched walk, directed acts, speech beats and ordinary attention on real MMD and VRM bodies, measure their final feet and draw them. See [Library trial](#library-trial).

**Use it for:** Proving the library performer on a rig of either format, or showing it to the owner.

**Use another tool for:** Judging the app: no app host, Natural, gaze or face runs.

`pnpm lab:motion3d trial` plays the [library performer](../../../motion-driver-humanoid/README.md) on a real MMD model, a real
VRM model or both, through the same director and performer frames, and measures and draws each final body.

```bash
pnpm lab:motion3d trial --mmd "$AIRI_QA_MMD_MODEL" --vrm packages/stage-ui/src/assets/vrm/models/AvatarSample-A/AvatarSample_A.vrm --out .temp/trial/dev-rigs --video --repeat
```

She rests for a 1 s warm-up, then stands at the origin facing +X. At `--goal-at` (1 s) the director gets a walk goal
`--distance` leg lengths ahead (4.6) at `--urgency` (0.5); at `--wave-at` (2.4 s) a wave toward a point on her
`--wave-side` (right, toward the camera, or left; `none` skips it). `--rest-phase` sets the rest loop's phase at scene
time 0, which decides which foot carries her weight. A negative distance needs `--distance=-3`. The scene runs
`--seconds` (8) at 60 Hz. `--reverse-to` adds a second goal at that distance from the origin: at `--reverse-at` (the
first goal's time plus 3.2 s, since the director keeps a goal 3 s before replacing it), or with `--reverse-strike`
one update `--reverse-update` (after) the first heel strike of that foot from then on, found by playing the scene
without it. The cue is scheduled by frame index, in the middle of its update.

`--scene` replaces those cues with a fixed scene. `performance` (30 s, walking 6.8 leg lengths unless `--distance` is
given) glances at 2.25 s, walks from 4.25 s, glances mid-walk at 8.38 s, watches the viewer from 12.5 s, nods at
17.6 s, waves at the viewer at 19.8 s, takes a touch on her right arm at 25 s and nods at 28.3 s. `bow` (8 s) bows at
1 s and gets a walk goal at 1.6 s that waits for the bow. `idle` (90 s) rests with the odd look, touch, nod, a bow and
a wave, to show holds, rest changes and repetition.

`--speech` (performance only, default `none`) replaces the nod at 17.6 s, the wave and the touch with speech: the
three phrases of the `qa:motion3d` performance scenario from 17.4 s to 27.95 s, with its ten stresses handed to the
performer as the app hands it the stresses found in her audio. `retimed` moves, drops and adds stresses at 20.95 s,
while the second phrase's first beat prepares. `interrupted` stops speech at 22 s, during a beat's preparation.
`late` opens on a stress 0.12 s in, so her first sound waits for the rest of that beat's preparation (at most
150 ms, the app's limit), and gives the third phrase's stresses only 0.15 s before its first. `summary.json` then
holds `speech`: the lead-in, when her first sound played, and per beat its stress, where a retime moved it, its
stroke, the offset between them, the preparation left out, and how long before the stroke the hips, the ribs and the
hand began to move (the first frame at which each had turned 30% of its largest turn in the beat). The checks add a
lead-in within 150 ms, every stroke within a frame of its stress, hips before ribs before hand for each beat that
starts with its whole preparation from a hand at rest (a hand still returning from the last beat on its side is
already moving), and no beat chosen after speech stops. `--style-energy` and `--arm-carry` set the per-model style, so a
run can check clearance and reach at both ends of its range; give a negative value with `=`, as in `--style-energy=-1`. Each MMD frame runs `MMDFramePipeline` with the library pose stage, grants and Ammo physics;
each VRM frame writes the normalized humanoid and runs `vrm.update`, with constraints and spring bones, from a file
loaded in Node without textures.

`<out>/summary.json` (`motion3d-library-trial` v4) holds the scene, its name, speech and style, every heel strike (`supports`, by scene frame), the
reversal's frame and the frame the director received it on, the first choices after it, the frame on which a foot
planted at the cue next lifts (`freeStep`), how far she carried on toward the discarded goal (`overrun`), and per body
what the final body does with its first free step (`bodies`): the first foot planted before the cue update to lift, the
foot that carries her, the support pivot at the landing, the free ankle's travel and landing lead, and the hips' speed
along the discarded direction. The step brakes or redirects when the hips fall to 0.08 leg lengths a second or less toward
the old goal after its landing and before the next lift, and stay there until the next step lands; a check that comes only on the step after, none
at all, or a frame with no foot on its anchor before the check fails `stride toward the discarded goal`. Every travel choice with its three cheapest
candidates and the rejected ones, act and rest choices, fallbacks and arrival, a 10 Hz timeline with the act and the gaze and head angles, `attention` (per look cue: when the eyes and then the head first turned 5 degrees toward it, the largest gaze and head turn toward it, and whether attention came back before a step; and, against the scene played without its looks, how far the route and footing changed), and per body: the format, the
first 12 hex digits of the file's SHA-256, the leg length, missing optional bones, the arrival error, and the contact
measures. Contact measures read the final ankle bone after the format's frame and carry the rig's heel or ball point
with it: the largest and 95th-percentile distance of a planted pivot from the world anchor the shared solver held for
it, its height off that anchor, the largest leg-solve reach error, how far the solve moved an anchored ankle from the retargeted track, when and on which foot that was worst, root continuity on the solved hips (top speed and the largest velocity change
between two frames, in leg lengths per second), the hips drop, how many acting frames also walked and kept a planted pivot within 0.01 leg lengths of its anchor, the least clearance of the acting forearm and fingers from the head's silhouette (an ellipse from the bind mesh above the neck, hair included) front on and in profile of the head as it faces, the least clearance of the waving forearm and hand from her face as the person she waves to sees it (a disc in front of the head, 0.8 of its smaller half-width, from the wave's target), and the mean resting arm hang.
`checks` lists the pass limits: planted pivots within 0.01 leg lengths of their anchors across and up, reach error
under 0.01, root speed at most the library's 3 leg lengths a second, arrival within 0.2 of the last goal, no
stride toward a discarded goal, a reversal delivered on the update it was scheduled for, no acting forearm inside the head's silhouette, no waving hand over the face from the wave's target, a glance that changes neither route nor footing, and eyes that turn before the head; the command exits 1 when one fails. `--repeat` runs the scene again on freshly
loaded models and reports IDENTICAL when the choices and a digest of every bone transform match; it exits 1 when they
differ. `--video` writes `<out>/trial.mp4` at 30 fps in real time, with the act and whether she is looking in its header: per body a three-quarter and a profile view of the
QA renderer's posed mesh, with posts every half leg length behind her line. The QA renderer draws no materials or face.

Limits: the heel and ball points come from the rig's bones, not the mesh, so the contact measures check that the
format's frame kept the solved feet on their anchors, not where the sole touches. The VRM loader skips textures. Only VRM 0.x files were
available locally, so the VRM 1.0 facing path has not run on a real model.
