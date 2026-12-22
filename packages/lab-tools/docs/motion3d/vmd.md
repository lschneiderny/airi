# VMD export

The run's body motion as a VMD file for the same PMX, to open in MikuMikuDance or in Blender with mmd_tools, where she has the model's materials, face, and hair and cloth physics, which `frames` and `clip` do not draw.
The bones are posed as `clip --pose trace` poses them, from the trace alone, so a run from another commit exports too: every traced bone is keyed with its local rotation under its posed parent, and the untraced root-level bone (`全ての親`, or `センター` on a rig without it) is keyed with the translation that carries the hips to the trace's root.
PMX append (grant) children, such as the leg D-bones, are left unkeyed for the player's own grant solve.
The trace does not record the twist bones (`腕捩`, `手捩`): they stay at bind and their turn lands on the joint below, so the forearm and hand point as recorded but the twist is not spread along the arm.
Every IK chain with a keyed link (`足ＩＫ`, `つま先ＩＫ`) is switched off by one property key at frame 0;
MMD and mmd_tools both read it (mmd_tools sets the bone's `mmd_ik_toggle`), and without it the IK would pull the keyed legs to its unkeyed target.
Keys are every second frame of the 60 Hz trace, so VMD frame n is motion time n / 30 s, warm-up included; the command prints the frame where scoring starts.
Rotations and positions are mirrored on z into MMD's left-handed axes, the inverse of `@moeru/three-mmd`'s VMD loading, with linear interpolation and Shift-JIS bone names.
`--model` must hash to the run's `rig.assetSha256`; the run records the hash, not the path. mmd_tools places VMD frame n at Blender frame n plus the current frame, so set the current frame to 0 before importing.
Exit 0 written, 2 on a usage error, a model that is not the run's, a trace that is not a 60 Hz headless run, or a keyed bone name without a Shift-JIS form of at most 15 bytes, 130 interrupted.

**Use it for:** Async review of body motion with the model's real look, hair and cloth included.

**Use another tool for:** Judging the face or lip sync: no morphs are written. Judging the app's frame pacing or the physics the app ran: the keys are 30 fps motion time, and the player simulates its own physics. Reviewing a rendered (non-headless) trace: refused.
